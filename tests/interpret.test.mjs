import assert from 'node:assert/strict'
import test from 'node:test'
import {makeFacts,interpret,validNote} from '../scripts/interpret.mjs'
import {quoteBoard} from '../site/quotes.js'
import pack from '../site/quotes.json' with {type:'json'}

// Offline contract checks only. No credentials, requests or generated files.
const rows=quoteBoard(pack).rows
const quote=rows.find(r=>r.price&&r.change>0&&r.high>r.low&&r.exchange==='bj')
const score={symbol:quote.symbol,price:quote.price,change:quote.change,score:87.5,
  vr:1.35,m20:.03,m60:-.11,vol:.027,dd:.193}
const facts=makeFacts(quote,score)
const note={
  summary:'当日上涨与近月表现方向相同，近季累计表现仍偏弱。',
  volume:'成交量高于此前均量，单日放量能否延续尚无数据支持。',
  risk:'近季回撤记录提示，仅凭近期涨幅难以判断整个区间的风险。'
}
const send=(output,reason='stop')=>Response.json({choices:[{finish_reason:reason,message:{content:JSON.stringify(output)}}]})

test('closing facts include only anonymous numeric measurements and preserve volume units',()=>{
  assert.equal(facts.percentile,87.5)
  assert.equal(facts.m20Pct,3)
  assert.equal(facts.m60Pct,-11)
  assert.equal(facts.volPct,2.7)
  assert.equal(facts.drawdownPct,19.3)
  assert.equal(facts.volumeRatio,1.35)
  assert.ok(facts.closePositionPct>=0&&facts.closePositionPct<=100)
  assert.ok(Math.abs(facts.vwapGapPct-100*(quote.price/(quote.amount/(100*quote.lots))-1))<.0001)
  for(const r of rows){
    const record=makeFacts(r)
    if(!r.time)assert.equal(record,null)
    else if(r.price==null)assert.deepEqual(record,{traded:0})
    else assert.ok(Object.values(record).every(Number.isFinite))
  }
  assert.equal(makeFacts(undefined),null)
  for(const patch of [{price:quote.price+1},{symbol:'other'},{change:NaN},{m60:Infinity},{dd:-.3}])
    assert.throws(()=>makeFacts(quote,{...score,...patch}))
})

test('one bounded request contains no raw data or user-provided text',async()=>{
  const requests=[]
  const result=await interpret(facts,'test-only',async (url,options)=>{
    requests.push([url,options])
    return send(note)
  })
  assert.deepEqual(result,note)
  assert.equal(requests.length,1)
  const [[url,options]]=requests
  assert.equal(url,'https://api.deepseek.com/chat/completions')
  assert.equal(options.redirect,'error')
  assert.ok(options.signal instanceof AbortSignal)
  const body=JSON.parse(options.body)
  assert.equal(body.model,'deepseek-flash')
  assert.equal(body.response_format.type,'json_object')
  assert.equal(body.thinking.type,'disabled')
  assert.ok(body.max_tokens<=550)
  assert.deepEqual(JSON.parse(body.messages[1].content),facts)
  for(const raw of [quote.name,quote.symbol,pack.date,'test-only',quote.time])
    assert.ok(!options.body.includes(raw))
  for(const bad of [null,{}, {...facts,prompt:'foo'}, {...facts,code:600000}, {...facts,m20Pct:NaN}, {...facts,vr:0}]){
    await assert.rejects(interpret(bad,'test-only',()=>requests.push('invalid')))
  }
  await assert.rejects(interpret(facts,'',()=>requests.push('missing key')))
  assert.equal(requests.length,1)
})

test('same-day analysis remains possible without a score or a price movement',async()=>{
  const limited=makeFacts(quote,{reason:'历史不足 61 日'})
  assert.ok(!('volumeRatio' in limited)&&!('percentile' in limited))
  const day={
    summary:'当日收盘高于昨收，历史动量暂时无法比较。',
    volume:'缺少历史成交量对照，无法比较当日与近期的交易活跃度。',
    risk:'仅凭当日振幅无法衡量跨期价格风险。'
  }
  assert.deepEqual(await interpret(limited,'test-only',(_,options)=>{
    const prompt=JSON.parse(options.body).messages[0].content
    assert.match(prompt,/只有单日行情/)
    assert.doesNotMatch(prompt,/volumeRatio|近月与近季涨跌/)
    return send(day)
  }),day)
  await assert.rejects(interpret(limited,'test-only',()=>send({...day,volume:'收盘偏强，显示当日买盘偏强。'})))
  await assert.rejects(interpret(limited,'test-only',()=>send(note)))
  const flat=makeFacts({...quote,low:quote.price,high:quote.price,open:quote.price})
  assert.ok(!('closePositionPct' in flat))
  const absent=makeFacts(rows.find(r=>r.time&&!r.price))
  const inactive={
    summary:'当日无成交，无法观察成交价格的变化。',
    volume:'缺少当日有效成交记录，无法比较交易活跃程度。',
    risk:'缺失价格不代表价格平稳，也不能据此推断波动风险。'
  }
  assert.deepEqual(await interpret(absent,'test-only',()=>send(inactive)),inactive)
  await assert.rejects(interpret(absent,'test-only',()=>send(note)))
})

test('reject unsafe or contradictory prose, failures never retry or expose response data',async()=>{
  for(const summary of ['建议明日逢低买入。','新闻利好带动上涨。','当日涨幅达到3%。','股价将翻一倍。','出现异常<script>。','https://example.com','内容不足']){
    assert.equal(validNote({...note,summary}),false)
  }
  assert.equal(validNote({...note,reason:'额外字段'}),false)
  for(const request of [
    ()=>send({...note,summary:'近月下跌与近季方向一致。'}),
    ()=>send({...note,volume:'当日缩量，成交活跃程度不高。'}),
    ()=>send({...note,risk:'当日股价下跌，短期风险上升。'}),
    ()=>send(note,'length'),()=>send({}),
    ()=>new Response('untrusted',{status:503}),()=>new Response('untrusted'),
    ()=>{throw Error('test-only')}
  ]){
    let count=0
    await assert.rejects(interpret(facts,'test-only',()=>{count++;return request()}),e=>!(/untrusted|test-only/.test(e.message)))
    assert.equal(count,1)
  }
})

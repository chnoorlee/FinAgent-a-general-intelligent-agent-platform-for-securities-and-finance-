import test from 'node:test'
import assert from 'node:assert/strict'
import {universe} from '../site/market.js'
import {prepare,assemble,infer,shouldGenerate} from '../scripts/market_brief.mjs'
import {matchesBrief,matchesStock,validateBrief} from '../site/brief.js'

// Offline contract tests only. No network, real credentials or production artifacts.
const date='2023-01-06'
const now=Date.parse('2023-01-07T08:00:00Z')
function sample(count=30) {
  return {mode:'ashare',date,completed_date:date,partial:false,
    stocks:universe.slice(0,count).map(({id})=>({
      id,partial:false,dates:[date],name:'不可发送',close:[123456.78],
      mom_20d:.02,mom_60d:-.05,vol_20d:.018,max_drawdown_250d:.15,volume_ratio:.84
    }))}
}
function reply(prepared) {
  return {summary:'样本近月普遍上涨，近季表现较弱。',risk:'历史回撤无法涵盖所有风险。',
    stocks:Object.fromEntries(Object.keys(prepared.input.rows).map(k=>[k,'近月上涨，近季下跌，成交量低于近期均值。']))}
}
const response = output => Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(output)}}]})

test('anonymous indicators and breadth only, stable after reordering',()=>{
  const data=sample()
  data.stocks[0].mom_20d=-.04
  const prepared=prepare(data,now)
  assert.deepEqual(prepared.input.rows['S'+prepared.order.indexOf(data.stocks[0].id)],[-400,-500,180,1500,84])
  assert.deepEqual(prepared.input.breadth,{sample:30,nearUp:29,nearDown:1,mediumUp:0,mediumDown:30,
    volumeAboveMean:0,drawdownBeyondTwentyPercent:0})
  assert.doesNotMatch(JSON.stringify(prepared.input),/sh\d|sz\d|不可发送|123456\.78|2023-/)
  data.stocks.reverse()
  assert.deepEqual(prepare(data,now).input,prepared.input)
})

test('reject stale or incomplete session, incorrect mode, invalid metrics or identities before inference',()=>{
  assert.equal(prepare(sample(24),now).order.length,24)
  assert.throws(()=>prepare(sample(23),now))
  assert.throws(()=>prepare(sample(),now+3*86400000))
  assert.throws(()=>prepare(sample(),Date.parse(date+'T14:59:59+08:00')))
  for (const patch of [{mode:'demo'},{partial:true},{completed_date:'2023-01-05'}]) {
    assert.throws(()=>prepare({...sample(),...patch},now))
  }
  for (const patch of [{id:'sh699999'},{id:universe[1].id},{partial:true},{dates:['2023-01-05']},
    {vol_20d:NaN},{mom_20d:null},{volume_ratio:Infinity},{max_drawdown_250d:-.5}]) {
    const data=sample()
    Object.assign(data.stocks[0],patch)
    assert.throws(()=>prepare(data,now))
  }
})

test('reject incomplete coverage, wrong metadata, figures, advice and unsafe text',()=>{
  const prepared=prepare(sample(24),now)
  const answer=reply(prepared)
  const brief=assemble(prepared,answer,now)
  assert.ok(validateBrief(brief))
  assert.deepEqual(assemble(prepared,{...answer,breadth:prepared.input.breadth},now),brief)
  for (const patch of [{generatedAt:date},{date:'2023-02-31'},{model:'other'},{facts:{}},{extra:true}]) {
    assert.equal(validateBrief({...brief,...patch}),false)
  }
  for (const summary of ['样本近月上涨3成。','预测上涨百分之十。','建议逢低买入。','新闻利好推动样本上涨。','样本涨幅<img>。']) {
    assert.throws(()=>assemble(prepared,{...answer,summary},now))
  }
  for (const S0 of ['近月与近季均下跌，成交量低于前期均量。','近月明显下跌，近季走低。','近月上涨，近季走高。','近月上涨，成交量显著高于近期均量。']) {
    assert.throws(()=>assemble(prepared,{...answer,stocks:{...answer.stocks,S0}},now))
  }
  delete answer.stocks.S0
  assert.throws(()=>assemble(prepared,answer,now))
  answer.stocks.S200='近月上涨，近季下跌，成交量低于近期均值。'
  assert.throws(()=>assemble(prepared,answer,now))
})

test('never replace an existing same-day or newer publication',()=>{
  const prepared=prepare(sample(),now)
  const brief=assemble(prepared,reply(prepared),now)
  assert.equal(shouldGenerate(prepared),true)
  assert.throws(()=>shouldGenerate(prepared,null))
  assert.equal(shouldGenerate(prepared,brief),false)
  assert.equal(shouldGenerate({...prepared,date:'2023-01-09'},brief),true)
  assert.throws(()=>shouldGenerate({...prepared,date:'2023-01-05'},brief))
  assert.throws(()=>shouldGenerate(prepared,{...brief,stocks:{}}))
})

test('AI matching uses the same completed date and exact ticker-level features',()=>{
  const data=sample()
  const prepared=prepare(data,now)
  const brief=assemble(prepared,reply(prepared),now)
  data.stocks.reverse()
  assert.ok(matchesBrief(brief,data))
  assert.ok(matchesBrief(brief,{...data,date:'2023-01-09',partial:true}))
  assert.equal(matchesBrief(brief,{...data,completed_date:'2023-01-09'}),false)
  data.stocks[0].volume_ratio=1.6
  assert.equal(matchesStock(brief,data,data.stocks[0]),false)
  assert.equal(matchesBrief(brief,data),false)
  assert.ok(matchesStock(brief,data,data.stocks[1]))
  data.stocks.shift()
  assert.equal(matchesBrief(brief,data),false)
})

test('one bounded JSON inference, no raw quotes, no partial output on failure',async()=>{
  const prepared=prepare(sample(),now)
  const requests=[]
  const brief=await infer(prepared,'test-only',async(url,options)=>{
    requests.push({url,options})
    return response(reply(prepared))
  })
  assert.ok(validateBrief(brief))
  assert.equal(requests.length,1)
  const [{url,options}]=requests
  assert.equal(url,'https://api.deepseek.com/chat/completions')
  assert.equal(options.redirect,'error')
  const body=JSON.parse(options.body)
  assert.equal(body.model,'deepseek-flash')
  assert.equal(body.thinking.type,'disabled')
  assert.equal(body.response_format.type,'json_object')
  assert.ok(body.max_tokens<=4096)
  assert.deepEqual(JSON.parse(body.messages[1].content),prepared.input)
  assert.doesNotMatch(options.body,/不可发送|123456\.78|test-only/)
  for (const [request,limit] of [
    [()=>new Response(null,{status:401}),1],
    [()=>new Response(null,{status:503}),2],
    [()=>{throw new Error('test-only')},2],
    [()=>response({}),2],
    [()=>Response.json({choices:[{finish_reason:'length'}]}),2]
  ]) {
    let calls=0
    await assert.rejects(infer(prepared,'test-only',async()=>{calls++;return request()}),e=>!e.message.includes('test-only'))
    assert.equal(calls,limit)
  }
})

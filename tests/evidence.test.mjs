import test from 'node:test'
import assert from 'node:assert/strict'
import {collectEvidence,contextReader} from '../scripts/stock_context.mjs'
import {validEvidence,evidenceTTL,coverage} from '../site/evidence.js'
import {interpret} from '../scripts/interpret.mjs'
import {readSource} from '../scripts/source_http.mjs'
import {requestInsight} from '../site/insight.js'

// These fixtures are used only by offline contract tests. Public data is always fetched.
const session='2025-12-25',now=Date.parse(session+'T18:00:00+08:00')
const quote={symbol:'600089',name:'测试',price:10,amount:1000}
const event={title:'测试标题',source:'测试来源',date:session,time:'17:01'}
const evidence={checkedAt:now,
  news:[{...event,url:'https://finance.eastmoney.com/a/1.html'}],
  announcements:[{...event,title:'测试公告',url:'https://data.eastmoney.com/notices/detail/600089/test.html'}],
  financials:{period:'2025-09-30',date:'2025-10-31',revenue:500000000,profit:12000000,
    revenueYoY:2.3,profitYoY:-3.9,source:'东方财富',url:'https://emweb.eastmoney.com/PC_HSF10/FinanceAnalysis/Index?type=web&code=SH600089'},
  flow:{date:session,net:-50,pct:-5,source:'东方财富',url:'https://data.eastmoney.com/zjlx/600089.html'}
}
const facts={traded:1,dayPct:1,openPct:0,intraPct:1,rangePct:2}
const note={summary:'营收同比增长，归母净利润同比下降。',volume:'主力净流出与收盘上涨方向不一致。',
  context:'公告与报道的主题有别。',risk:'标题无法反映完整内容。'}
const send=body=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(body)}}]})

test('untrusted origin, redirect, oversized streams and response errors cannot feed the model',async()=>{
  let calls=0
  const url='https://datacenter-web.eastmoney.com/'
  const request=async(_,o)=>{
    calls++
    assert.equal(o.redirect,'error')
    assert.equal(o.credentials,'omit')
    return new Response('ok')
  }
  for(const bad of ['http://datacenter-web.eastmoney.com',url.replace('com','com.evil'),
    'https://user@datacenter-web.eastmoney.com','https://127.0.0.1','https://datacenter-web.eastmoney.com:4443/'])
    await assert.rejects(readSource(bad,{request}))
  assert.equal(calls,0)
  assert.equal(await readSource(url,{request}),'ok')
  for(const r of [new Response('x'.repeat(512*1024+1)),new Response('moved',{status:302}),new Response('x',{status:500})]){
    await assert.rejects(readSource(url,{request:async()=>r}))
  }
})

test('source and date filters reject future disclosures, intraday mismatches and unsafe links',()=>{
  assert.ok(validEvidence(evidence,session,now))
  for(const patch of [
    {news:[{...evidence.news[0],time:'18:01'}]},
    {news:[{...evidence.news[0],url:'javascript:void(0)'}]},
    {announcements:[{...evidence.announcements[0],title:'<img onerror=alert(1)>'}]},
    {flow:{...evidence.flow,date:'2025-12-24'}},{flow:{...evidence.flow,net:null}},
    {financials:{...evidence.financials,date:'2025-12-26'}},
    {financials:{...evidence.financials,period:'2025-12-31'}}
  ])assert.equal(validEvidence({...evidence,...patch},session,now),false)
})

test('partial failure is explicit, non-trading symbols never request flow, clicks coalesce and expire',async()=>{
  let calls=0,flows=0
  const read=contextReader((q,date,at)=>collectEvidence(q,date,at,{
    news:async()=>{calls++;return evidence.news},announcements:async()=>{throw Error('offline')},
    financials:async()=>evidence.financials,flow:async()=>{flows++;return evidence.flow}
  }))
  const [one,two]=await Promise.all([read(quote,session,now),read(quote,session,now)])
  assert.equal(one,two)
  assert.equal(coverage(one),3)
  assert.deepEqual(one.announcements,[])
  await read(quote,session,now+evidenceTTL-1)
  assert.equal(calls,1)
  await read(quote,session,now+evidenceTTL)
  assert.equal(calls,2)
  const absent=await read({...quote,price:null},session,now+evidenceTTL)
  assert.equal(absent.flow,null)
  assert.equal(flows,2)
  await assert.rejects(collectEvidence({symbol:'...'},session,now))
})

test('a single DeepSeek request receives all four sources as data, without URLs and without untrusted metadata',async()=>{
  let calls=0
  const request=async(url,options)=>{
    calls++
    assert.equal(url,'https://api.deepseek.com/chat/completions')
    const {messages}=JSON.parse(options.body)
    assert.equal(messages.length,2)
    const payload=JSON.parse(messages[1].content)
    assert.equal(payload.news[0].title,event.title)
    assert.equal(payload.announcements[0].time,'17:01')
    assert.equal(payload.financials.profitYoY,-3.9)
    assert.equal(payload.flow.net,-50)
    assert.equal(payload.session,session)
    assert.doesNotMatch(options.body,/https:|ignoredField|secret text/)
    return send(note)
  }
  const data={...evidence,news:[{...evidence.news[0],ignoredField:'secret text'}]}
  assert.deepEqual(await interpret(facts,'unused',request,data,session),note)
  assert.equal(calls,1)
  for(const patch of [{volume:'当日主力净流入，价格上涨。'},{summary:'营收同比下降，归母净利润同比增长。'},
    {summary:'建议买入该股票。'},{risk:'增长三个百分点。'}, {context:undefined}]){
    await assert.rejects(interpret(facts,'unused',()=>send({...note,...patch}),evidence,session))
  }
  await assert.rejects(interpret(facts,'unused',()=>send(note),{...evidence,flow:null},session))
})

test('a disclosure title on estimated related-party transactions never licenses a forecast or approval claim',async()=>{
  const data={...evidence,announcements:[{...evidence.announcements[0],title:'关于年度日常关联交易预计的公告'}]}
  const item={...note,context:'公告涉及日常关联交易预计，报道关注公司业务。',risk:'需查阅关联交易预计公告原文，核实交易内容与定价依据。'}
  assert.deepEqual(await interpret(facts,'unused',()=>send(item),data,session),item)
  await assert.rejects(interpret(facts,'unused',()=>send(item),evidence,session))
  for(const patch of [{context:'公告所涉关联交易预计提高收益。'},{risk:'关联交易尚待股东会审议。'},
    {summary:'当日收跌，成交相对疲弱。'},{summary:'当日低开，尾盘有所回升。'},
    {volume:'主力净流出与股价上涨方向一致。'}])
    await assert.rejects(interpret(facts,'unused',()=>send({...item,...patch}),data,session))
})

test('missing evidence never permits attribution, unsupported trends or trading recommendations',async()=>{
  const newsOnly={...evidence,announcements:[],financials:null,flow:null}
  const observation={summary:'报道提到公司业务变化。',volume:'缺少当日有效报价，交易表现无法判断。',
    context:'报道聚焦业务进展。',risk:'标题无法反映完整内容。'}
  const run=patch=>interpret({traded:-1},'unused',()=>send({...observation,...patch}),newsOnly,session)
  assert.deepEqual(await run({}),observation)
  await assert.rejects(run({volume:'收盘位置位于区间上沿。'}))
  await assert.rejects(interpret({traded:0},'unused',()=>send({...observation,volume:'当日无成交，收盘位置位于区间上沿。'}),newsOnly,session))
  for(const patch of [{context:'公告披露重大资产重组。'},{summary:'今日股价上涨，市场表现活跃。'},
    {risk:'预计股价翻倍，可以继续持有。'},{summary:'营业收入增长十倍。'},{context:'已知营收十亿元。'},
    {context:'归母净利润同比大幅提升。'},{volume:'买盘承接偏强。'},{volume:'收盘上涨，交易活跃。'}])await assert.rejects(run(patch))
  for(const patch of [{risk:'营收同比下滑，增长难以维持。'},{summary:'当日主力呈净流入。'}])
    await assert.rejects(interpret(facts,'unused',()=>send({...note,...patch}),evidence,session))
})

test('the panel keeps dated citations when the model fails, escapes HTML and rechecks on a later click',async t=>{
  const stamp=t.mock.method(Date,'now',()=>now+1000)
  const panel={isConnected:true,dataset:{symbol:quote.symbol,date:session},body:{},querySelector(){return this.body}}
  const doc={symbol:quote.symbol,date:session,scope:'quote',cached:false,generatedAt:new Date(now).toISOString(),
    model:'deepseek-flash',evidence,note,close:{source:'腾讯财经',time:'15:00:01'}}
  const responses=[Response.json({...doc,evidence:{...evidence,news:[{...evidence.news[0],url:'javascript:alert(1)'}]}}),
    Response.json({...doc,note:null},{status:502}),Response.json(doc),Response.json({...doc,cached:true})]
  const spy=t.mock.method(globalThis,'fetch',async()=>responses.shift())
  await requestInsight(panel,'/api/')
  assert.doesNotMatch(panel.body.innerHTML,/javascript:|insight-article/)
  for(const status of ['error','ready']){
    await requestInsight(panel,'/api/')
    assert.equal(panel.dataset.state,status)
    for(const token of ['2025-09-30','2025-10-31 披露','2025-12-25 17:01','收盘后','-50.00 元',
      '平台展示','资料核对 · 4/4','腾讯财经','noopener noreferrer'])assert.ok(panel.body.innerHTML.includes(token),token)
  }
  await requestInsight(panel,'/api/')
  assert.equal(spy.mock.callCount(),3)
  stamp.mock.mockImplementation(()=>now+evidenceTTL)
  await requestInsight(panel,'/api/')
  assert.equal(spy.mock.callCount(),4)
})

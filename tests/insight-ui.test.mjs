import test from 'node:test'
import assert from 'node:assert/strict'
import {insightPanel,requestInsight} from '../site/insight.js'

const date='2025-12-25',api='/api/'
const reply=(symbol,overrides={})=>({
  symbol,date,model:'deepseek-flash',generatedAt:'2025-12-25T08:30:00.000Z',cached:false,scope:'full',
  note:{summary:'摘要',volume:'成交观察',risk:'风险提示'},...overrides
})
function panel(symbol) {
  return {isConnected:true,dataset:{symbol,date},body:{},querySelector(){return this.body}}
}

test('rendering does not submit requests, leaks no markup and offers no analysis for missing quotes',t=>{
  const spy=t.mock.method(globalThis,'fetch',()=>assert.fail('Unexpected inference'))
  const html=insightPanel({symbol:'601288',name:'<img onerror="x">'},date)
  assert.match(html,/data-state="idle"/)
  assert.match(html,/data-insight-request/)
  assert.doesNotMatch(html,/<img/)
  assert.doesNotMatch(insightPanel(null,date),/data-insight-request/)
  assert.doesNotMatch(insightPanel({symbol:'123'},date),/data-insight-request/)
  assert.equal(spy.mock.callCount(),0)
})

test('concurrent clicks coalesce, duplicate panels update, and other dates stay independent',async t=>{
  const code='601288',a=panel(code),b=panel(code),c=panel('920002')
  a.ownerDocument={querySelectorAll:()=>[b,c]}
  const spy=t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(url,api+'insight')
    assert.equal(opts.credentials,'omit')
    assert.equal(opts.method,'POST')
    assert.deepEqual(JSON.parse(opts.body),{symbol:code,date})
    return Response.json(reply(code))
  })
  await Promise.all([requestInsight(a,api),requestInsight(b,api)])
  assert.equal(a.dataset.state,'ready')
  assert.match(a.body.innerHTML,/本次生成 · 2025-12-25 16:30/)
  assert.equal(b.body.innerHTML,a.body.innerHTML)
  assert.equal(c.body.innerHTML,undefined)
  await requestInsight(a,api)
  assert.match(insightPanel({symbol:code},date,true),/复用解读/)
  assert.match(insightPanel({symbol:code},'2025-12-26'),/data-state="idle"/)
  assert.equal(spy.mock.callCount(),1)
})

test('rejects mismatched or untrusted notes and surfaces rate limits without automatic retries',async t=>{
  const el=panel('920002')
  const responses=[
    Response.json(reply('601288')),
    Response.json(reply('920002',{note:{summary:'<script>',volume:'量',risk:'风险'}})),
    new Response(null,{status:429}),
    Response.json(reply('920002',{scope:'quote',cached:true}))
  ]
  const spy=t.mock.method(globalThis,'fetch',async()=>responses.shift())
  for(const pattern of [/暂未收到/,/暂未收到/,/请求过于频繁/,/仅依据当日行情/]){
    await requestInsight(el,api)
    assert.match(el.body.innerHTML,pattern)
    assert.doesNotMatch(el.body.innerHTML,/<script>/)
  }
  assert.equal(spy.mock.callCount(),4)
  assert.match(el.body.innerHTML,/复用解读/)
})

test('stale and absent sessions stop without retry, late results cannot overwrite a changed stock',async t=>{
  const el=panel('300001')
  const responses=[new Response(null,{status:409}),new Response(null,{status:422}),Response.json(reply('300001'))]
  t.mock.method(globalThis,'fetch',async()=>responses.shift())
  for(const text of [/刷新页面/,/缺少可核验/]){
    await requestInsight(el,api)
    assert.match(el.body.innerHTML,text)
    assert.doesNotMatch(el.body.innerHTML,/data-insight-request/)
  }
  const task=requestInsight(el,api)
  el.dataset.symbol='300002'
  await task
  assert.doesNotMatch(el.body.innerHTML,/本次生成/)
})

test('pending work has a polling cap and stops when a dialog closes',async t=>{
  const el=panel('300003')
  t.mock.method(globalThis,'setTimeout',done=>done())
  const spy=t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:202}))
  await requestInsight(el,api)
  assert.equal(spy.mock.callCount(),6)
  assert.match(el.body.innerHTML,/查看进度/)
  const task=requestInsight(el,api)
  el.closest=()=>({})
  await task
  assert.equal(spy.mock.callCount(),7)
})

test('only the latest twelve generated notes survive in page memory',async t=>{
  t.mock.method(globalThis,'fetch',async(_,opts)=>Response.json(reply(JSON.parse(opts.body).symbol,{scope:'suspended'})))
  for(let i=0;i<=12;i++)await requestInsight(panel(String(600100+i)),api)
  assert.match(insightPanel({symbol:'600100'},date),/data-state="idle"/)
  assert.match(insightPanel({symbol:'600101'},date),/当日无成交/)
})

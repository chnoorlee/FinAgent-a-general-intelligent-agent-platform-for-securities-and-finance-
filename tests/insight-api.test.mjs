import assert from 'node:assert/strict'
import test from 'node:test'
import {createHandler} from '../api/insight.mjs'
import {analyze} from '../scripts/insight_store.mjs'
import {quoteBoard} from '../site/quotes.js'
import pack from '../site/quotes.json' with {type:'json'}

const book=quoteBoard(pack),date=book.date
const start=Date.parse(date+'T16:50:00+08:00')
const env={DEEPSEEK_API_KEY:'unused',BLOB_READ_WRITE_TOKEN:'unused',VERCEL_ENV:'production'}
const observation={summary:'收盘高于前一交易日。',volume:'缺少可比较的历史均量。',risk:'无法判断波动是否持续。'}
const symbol='601288',ip='192.0.2.1'
function memory(){
  let data=null
  return {
    async read(){return structuredClone(data)},
    async write(state,etag){
      if(etag!==data?.etag)throw Error('Conflict')
      data={state:structuredClone(state),etag:String(Number(etag||0)+1)}
    }
  }
}
function client(options={}){
  const store=memory(),calls=[]
  const handler=createHandler({
    env,store,clock:()=>start,snapshot:async()=>({book}),
    context:async quote=>({checkedAt:start,news:[],announcements:quote.time?[{title:'测试用公告标题',date,
      source:'东方财富',url:'https://data.eastmoney.com/notices/stock/'+quote.symbol+'.html'}]:[],financials:null,flow:null}),
    generate:async facts=>{calls.push(facts);return observation},...options
  })
  async function send(body={symbol,date},headers={},method='POST',url='/api/insight'){
    const req={url,method,headers:{origin:'https://finagent-desk.vercel.app',
      'content-type':'application/json','x-vercel-forwarded-for':ip,...headers},body}
    const res={headers:{},setHeader(k,v){this.headers[k]=v},end(value){this.data=value?JSON.parse(value):null}}
    await handler(req,res)
    assert.match(res.headers['Cache-Control'],/no-store/)
    return {status:res.statusCode,data:res.data,headers:res.headers}
  }
  return {send,calls,store}
}
test('Only two public frontends can request one dated symbol, with no model input supplied by clients',async()=>{
  const {send,calls}=client()
  const preflight=await send(null,{origin:'https://chnoorlee.github.io'},'OPTIONS')
  assert.equal(preflight.status,204)
  assert.equal(preflight.headers['Access-Control-Allow-Origin'],'https://chnoorlee.github.io')
  assert.equal((await send(null,{origin:'null'})).status,403)
  assert.equal((await send(null,{origin:'https://example.com'})).status,403)
  assert.equal((await send(null,{},'GET')).status,405)
  assert.equal((await send(null,{},'POST','/api/insight?x')).status,400)
  assert.equal((await send(undefined,{'content-type':'text/plain'})).status,415)
  assert.equal((await send(undefined,{'content-length':'257'})).status,413)
  for(const invalid of ['{',[],{symbol,date,prompt:'unsafe'},{symbol:601288,date},{symbol:'000000',date}]){
    assert.equal((await send(invalid)).status,400)
  }
  assert.equal((await send({symbol,date:'2010-01-01'})).status,409)
  assert.equal((await send({symbol:book.rows.find(q=>!q.time).symbol,date})).status,422)
  assert.equal((await client({clock:()=>start+11*86400000}).send()).status,409)
  assert.equal((await client({env:{...env,VERCEL_ENV:'preview'}}).send()).status,503)
  assert.equal(calls.length,0)
})
test('One click on a non-archive stock. Other clients reuse the same validated note.',async()=>{
  const {send,calls,store}=client()
  const a=await send(JSON.stringify({symbol,date}))
  const b=await send(undefined,{origin:'https://chnoorlee.github.io','x-vercel-forwarded-for':'192.0.2.9'})
  assert.equal(a.status,200)
  assert.equal(a.data.cached,false)
  assert.deepEqual(b.data,{...a.data,cached:true})
  assert.equal(b.data.scope,'quote')
  assert.equal(calls.length,1)
  assert.equal('symbol' in calls[0],false)
  assert.ok(!JSON.stringify(await store.read()).includes(ip))
  assert.equal((await send({symbol:book.rows.find(q=>q.time&&!q.price).symbol,date})).data.scope,'suspended')
})
test('only a deliberate request can pay for updated news, and a transient outage preserves the fuller note',async()=>{
  let news={title:'测试公司最新动态',date,source:'东方财富',url:'https://finance.eastmoney.com/a/1.html'}
  const row={title:'公司公告标题',date,source:'东方财富',url:'https://data.eastmoney.com/notices/stock/'+symbol+'.html'}
  let checkedAt=start
  const {send,calls,store}=client({context:async()=>({checkedAt,announcements:[row],
    news:news?[news]:[],flow:null,financials:null})})
  assert.equal((await send()).data.cached,false)
  checkedAt+=500
  news.url='https://finance.eastmoney.com/a/2.html'
  assert.equal((await send()).data.cached,true)
  news.title='测试公司进展更新'
  assert.equal((await send(undefined,{'x-finagent-check':'1'})).status,503)
  assert.equal(calls.length,1)
  assert.equal((await send()).data.cached,false)
  const last=news
  news=null
  const partial=await send()
  assert.equal(partial.status,503)
  assert.equal(partial.data.degraded,true)
  news=last
  assert.equal((await send()).data.cached,true)
  assert.equal(calls.length,2)
  assert.doesNotMatch(JSON.stringify(await store.read()),/公司进展|公司最新|eastmoney/)
})

test('directory-only listings use public disclosures without inventing a quote or charging for empty results',async()=>{
  const missing=book.rows.find(q=>!q.time).symbol
  const announcements=[]
  const {send,calls}=client({context:async()=>({checkedAt:start,announcements,news:[],financials:null,flow:null})})
  assert.equal((await send()).status,503)
  assert.equal((await send({symbol:missing,date})).status,422)
  assert.equal(calls.length,0)
  announcements.push({title:'公司公告标题',date,source:'东方财富',url:'https://data.eastmoney.com/notices/stock/'+missing+'.html'})
  const result=await send({symbol:missing,date})
  assert.equal(result.status,200)
  assert.equal(result.data.scope,'disclosures')
  assert.equal(result.data.close,null)
  assert.deepEqual(calls,[{traded:-1}])
})
test('Two independent workers race for the first write and only one calls the model',async()=>{
  const store=memory()
  let done,notify
  const stopped=new Promise(r=>{done=r}),started=new Promise(r=>{notify=r})
  let calls=0
  const options={store,async generate(){calls++;notify();await stopped;return observation}}
  const left=client(options),right=client(options)
  const pending=[left.send(),right.send()]
  await started
  const first=await Promise.race(pending)
  assert.equal(first.status,202)
  done()
  assert.deepEqual((await Promise.all(pending)).map(r=>r.status).sort(),[200,202])
  assert.equal(calls,1)
  assert.equal((await store.read()).state.used,1)
})
test('Provider failures consume quota once, do not leak details and do not trigger a retry',async()=>{
  let count=0
  const {send,store}=client({generate:async()=>{count++;throw Error('private details')}})
  assert.equal((await send()).status,502)
  const second=await send()
  assert.equal(second.status,502)
  assert.doesNotMatch(JSON.stringify(second),/private details/)
  assert.equal(count,1)
  assert.equal((await store.read()).state.used,1)
  for(const read of [async()=>{throw Error('down')},async()=>({etag:'1',state:{}})]){
    const app=client({store:{read}})
    assert.equal((await app.send()).status,503)
    assert.equal(app.calls.length,0)
  }
})
test('Shared quota resets at Beijing midnight, retains a matching close and rotates notes FIFO',async()=>{
  const store=memory()
  const symbols=book.rows.filter(q=>q.price).slice(0,260).map(q=>q.symbol)
  let now=start
  const use=(index,address=ip,session=date)=>analyze({store,date:session,scope:'quote',symbol:symbols[index],
    clock:()=>now,ip:address,key:'test',generate:async()=>observation})
  for(let i=0;i<240;i++){
    if(i===6)assert.equal((await use(i,'0')).status,429)
    if(i===60)assert.equal((await use(i,'0')).status,429)
    if(i%6===0)now+=61000
    assert.equal((await use(i,String(Math.floor(i/60)))).status,200)
  }
  assert.equal((await use(240)).status,429)
  assert.equal((await use(0)).cached,true)
  now=Date.parse(date+'T00:00:00+08:00')+86400000
  assert.equal((await use(0)).cached,true)
  for(let i=240;i<257;i++)assert.equal((await use(i,String(i))).status,200)
  const {state}=await store.read()
  assert.equal(state.used,17)
  assert.equal(Object.keys(state.entries).length,256)
  assert.ok(!state.entries[symbols[0]])
  assert.ok(state.entries[symbols[1]])
  now+=3*86400000
  const later=new Date(now).toISOString().slice(0,10)
  assert.equal((await use(1,ip,later)).cached,false)
  assert.equal((await use(2)).status,409)
  assert.deepEqual(Object.keys((await store.read()).state.entries),[symbols[1]])
})
test('A corrected close invalidates the stored note. Late history alone does not trigger another charge',async()=>{
  const store=memory()
  let calls=0
  const use=(quote,scope)=>analyze({symbol,date,scope,key:'test',ip,store,clock:()=>start,
    dailyFacts:quote,generate:async()=>{calls++;return observation}})
  const dailyFacts={traded:1,dayPct:1.21}
  assert.equal((await use(dailyFacts,'quote')).cached,false)
  assert.equal((await use(dailyFacts,'full')).cached,true)
  assert.equal((await use({...dailyFacts,dayPct:1.25},'full')).cached,false)
  assert.equal(calls,2)
})

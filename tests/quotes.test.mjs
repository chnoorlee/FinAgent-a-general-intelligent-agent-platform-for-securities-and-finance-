import test from 'node:test'
import assert from 'node:assert/strict'
import pack from '../site/quotes.json' with {type:'json'}
import {validSnapshot,quoteBoard,comparePacks,ticker,validIdentity} from '../site/quotes.js'
import {boardFilters,selectRows} from '../site/board.js'
import {assemble,directory,parseBatch} from '../scripts/quote_feed.mjs'
import handler,{shouldPoll} from '../api/market.mjs'

const at=s=>Date.parse(s+'+08:00')
const stamp=at('2026-12-25T17:00:00')
const rows=pack.rows.map(r=>r.slice(0,3))
const book=quoteBoard(pack)
const filtered=(f={},fav)=>selectRows(book,{...boardFilters(),...f},fav,!!fav)

test('all three exchanges, dated coverage, breadth and watchlist agree',()=>{
  const listed=filtered()
  assert.equal(listed.length,book.quoted+filtered({state:'zero'}).length)
  assert.equal(book.up+book.down+book.flat,book.quoted)
  assert.equal(listed.length+filtered({state:'missing'}).length,book.total)
  assert.equal(['sh','sz','bj'].reduce((n,group)=>n+filtered({group}).length,0),listed.length)
  assert.ok(filtered({group:'science'}).length>500)
  assert.ok(filtered({group:'growth'}).length>1000)
  assert.equal(filtered({q:'BJ920002'})[0].id,'bj920002')
  assert.ok(filtered({q:' WDZC ',group:'bj'}).some(s=>s.name==='万达轴承'))
  assert.equal(filtered({q:'万达轴承'},new Set(['920002']))[0].symbol,'920002')
  assert.equal(filtered({state:'flat'}).length,book.flat)
  assert.ok(filtered({state:'zero'}).every(s=>s.change===null))
  assert.ok(filtered({state:'missing'}).every(s=>!s.time&&s.change===null))
  assert.ok(listed[0].amount>=listed[1].amount)
})

test('directory accepts only the ordered A-share block, without historical tickers',()=>{
  const data=rows.map(([code,zwjc,pinyin])=>({code,zwjc,pinyin,category:'A股'}))
  assert.deepEqual(directory([...data,{category:'B股'},data[0]]),rows)
  assert.throws(()=>directory(data))
  assert.throws(()=>directory([...data,data[0],{category:'B股'}]))
  for(const id of ['000000','900901','200002','689009','830799','510050'])assert.equal(validIdentity([id,'证券','']),false)
  assert.equal(validIdentity(['600000','-1','']),false)
})

test('reject a corrupted quote, duplicate, wrong lot units, future or incomplete session',()=>{
  const i=pack.rows.findIndex(r=>r.length===12)
  for(const change of [
    r=>r[4]='?',r=>r[10]*=100,r=>r[5]=r[8]+1,r=>r[3]='09:00:00',r=>r[0]=pack.rows[i+1][0]
  ]){
    const copy=structuredClone(pack)
    change(copy.rows[i])
    assert.equal(validSnapshot(copy),false)
  }
  assert.equal(validSnapshot({...pack,rows:pack.rows.filter(r=>!r[0].startsWith('920'))}),false)
  assert.equal(validSnapshot(pack,at(pack.date+'T08:00:00')),false)
  assert.equal(validSnapshot({...pack,date:'2026-12-26'},at('2026-12-27T00:00:00')),false)
  const reduced={...pack,rows:[...pack.rows]}
  reduced.rows[i]=rows[i]
  assert.ok(comparePacks(pack,reduced)>0)
})

test('no blending across dates, regressive replacements or batch-sized gaps',()=>{
  const records=new Map(pack.rows.filter(r=>r.length>3).map(r=>[ticker(r[0]),{date:pack.date,fields:r.slice(3)}]))
  const ids=[...records.keys()]
  const merge=()=>assemble(rows,'previous',records,pack)
  records.get(ids[0]).date='2000-01-03'
  const result=merge()
  assert.equal(result.rows.find(r=>ticker(r[0])===ids[0]).length,3)
  assert.equal(result.date,pack.date)
  for(const id of ids.slice(1,7))records.delete(id)
  assert.throws(merge,/coverage/)
  assert.throws(()=>assemble(rows,'cninfo',new Map(),pack))
})

test('directory fallback preserves its original date, never carries prices, and expires after seven days',()=>{
  const records=new Map(pack.rows.filter(r=>r.length>3).map(r=>[ticker(r[0]),{date:pack.date,fields:r.slice(3)}]))
  const earlier=n=>new Date(Date.parse(pack.date)-n*86400000).toISOString().slice(0,10)
  const prior={...pack,directory:'previous',date:earlier(1),directoryDate:earlier(7)}
  const id=records.keys().next().value
  records.delete(id)
  const merge=()=>assemble(rows,'previous',records,prior)
  const restored=quoteBoard(merge())
  assert.equal(restored.directoryDate,earlier(7))
  assert.equal(restored.byCode.get(id.slice(2)).price,undefined)
  prior.directoryDate=earlier(8)
  assert.throws(merge,/expired directory/)
  assert.ok(validSnapshot(assemble(rows,'cninfo',records,prior)))
  assert.equal(validSnapshot({...pack,directory:'previous'}),false)
})

test('quote transport verifies identity, timestamp, duplicates, STAR and Sina volume units',()=>{
  const id='sh688001'
  const request=new Set([id])
  const fields=['1','华兴源创','688001','12.06','12.06','12.05','800925']
  fields[30]='20261225161500'
  fields[33]='12.13'
  fields[34]='12.01'
  fields[35]='12.06/800925/9682123'
  const line=()=>'v_'+id+'="'+fields.join('~')+'";'
  const parse=(s=line())=>parseBatch(s,'T',request,stamp)
  const value=parse().get(id)
  assert.equal(value.fields.at(-2),8009.25)
  assert.equal(parse(line()+'\n'+line()).size,0)
  assert.equal(parseBatch(line(),'T',request,stamp-7200000).size,0)
  fields[2]='688002'
  assert.equal(parse().size,0)
  const sina=['华兴源创','12.05','12.06','12.06','12.13','12.01','','','800925','9682123']
  sina[30]='2026-12-25'
  sina[31]='16:15:00'
  const result=parseBatch('var hq_str_'+id+'="'+sina.join(',')+'";','S',request,stamp)
  assert.deepEqual(result.get(id).fields.slice(2),value.fields.slice(2))
})

test('weekend recovery distinguishes closing observations from intraday snapshots',()=>{
  const close={date:'2026-12-25',rows:[Array(12).fill('15:30:00')]}
  const weekend=at('2026-12-26T10:00:00')
  assert.equal(shouldPoll(close,weekend),false)
  assert.equal(shouldPoll({...close,rows:[Array(12).fill('11:30:00')]},weekend),true)
  assert.equal(shouldPoll(close,at('2026-12-28T09:31:00')),true)
  assert.equal(shouldPoll(close,at('2026-12-28T19:31:00')),true)
})

test('public API rejects parameters and writes and serves the verified bundle through an outage',async t=>{
  t.mock.method(Date,'now',()=>at(pack.date+'T19:45:00'))
  const attempts=t.mock.method(globalThis,'fetch',async()=>{throw Error('offline')})
  const res={headers:{},setHeader(k,v){this.headers[k]=v},end(body){this.body=body}}
  await handler({method:'POST',url:'/api/market'},res)
  assert.equal(res.statusCode,405)
  await handler({method:'GET',url:'/api/market?x=1'},res)
  assert.equal(res.statusCode,400)
  assert.equal(attempts.mock.callCount(),0)
  await handler({method:'GET',url:'/api/market'},res)
  assert.equal(res.statusCode,200)
  assert.equal(res.headers['X-FinAgent-Source'],'bundled')
  assert.equal(res.headers['X-FinAgent-Date'],pack.date)
  assert.ok(validSnapshot(JSON.parse(res.body)))
})
test('an intraday laggard cannot replace a completed close with the same median',()=>{
  const partial=structuredClone(pack)
  partial.rows.find(r=>r.length===12)[3]='14:59:59'
  assert.ok(validSnapshot(partial))
  assert.ok(comparePacks(partial,pack)<0)
  assert.ok(comparePacks(pack,partial)>0)
  assert.equal(comparePacks(pack,structuredClone(pack)),0)
})

import {adjustSina,adjustedBars} from '../site/market.js'
import assert from 'node:assert/strict'
import test from 'node:test'

test('ex-date adjustment uses the divisor effective that session, leaving volume unchanged',()=>{
  const daily=['2024-06-03','2024-06-04','2024-06-05'].map((day,i)=>({
    day,open:'10',high:'11',low:'4',close:i?'5':'10',volume:'6000'
  }))
  const text='var sh601288qfq={"total":2,"data":[{"d":"2024-06-04","f":"1"},{"d":"1900-01-01","f":"2"}]}\n/* signature */'
  const bars=adjustSina('sh601288',daily,text)
  assert.deepEqual(bars.map(r=>Number(r[2])),[5,5,5])
  assert.deepEqual(bars.map(r=>r[5]),Array(3).fill('6000'))
  for(const bad of ['wrong',text.replace('601288','600001'),text.replace('1900','2025'),
    text.replace('"2"','"0"'),text.replace('06-04','06-06'),text.replace('06-04','02-30'),text+';foo()']){
    assert.throws(()=>adjustSina('sh601288',daily,bad))
  }
})
test('matching OHLC alone cannot validate a missing ex-date factor',async t=>{
  const date='2026-12-25'
  t.mock.method(Date,'now',()=>Date.parse(date+'T12:00Z'))
  const s={id:'sh601288',name:'农业银行',previous:5,open:5,price:5,high:5,low:5,lots:60}
  const daily=['2026-12-24',date].map((day,i)=>{
    const price=i?'5':'10'
    return {day,open:price,high:price,low:price,close:price,volume:'6000'}
  })
  let old='1'
  t.mock.method(globalThis,'fetch',async url=>url.includes('qfq.js')?
    new Response('var sh601288qfq='+JSON.stringify({total:2,data:[{d:date,f:'1'},{d:'1900-01-01',f:old}]})):
    Response.json(daily))
  await assert.rejects(adjustedBars(s,'sina',date))
  old='2'
  assert.deepEqual((await adjustedBars(s,'sina',date)).close,[5,5])
})
test('the model can verify the CSI 300 calendar via named quotes when primary feeds fail',async t=>{
  const {benchmarkBars}=await import('../site/market.js')
  const date='2026-12-25'
  t.mock.method(Date,'now',()=>Date.parse(date+'T12:00Z'))
  const qt=['1','CSI300','000300','4301','4300','4300']
  qt[30]='20261225153000'
  const daily=['2026-12-24',date].map(day=>({day,open:'4300',high:'4310',low:'4300',close:'4301',volume:'6000'}))
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.startsWith('https://qt.gtimg.cn/'))return new Response('v_sh000300="'+qt.join('~')+'";')
    if(url.startsWith('https://quotes.sina.cn/'))return Response.json(daily)
    throw Error('Unavailable')
  })
  assert.equal((await benchmarkBars(date)).source,'新浪财经 / 腾讯财经')
  qt[2]='000001'
  await assert.rejects(benchmarkBars(date))
})
test('chart endpoint verifies the adjusted fallback against the last published close',async t=>{
  const {default:handler}=await import('../api/bars.mjs')
  const {default:pack}=await import('../site/quotes.json',{with:{type:'json'}})
  t.mock.method(Date,'now',()=>Date.parse(pack.date+'T14:00Z'))
  const [symbol,,,,,close,previous,open,high,low,lots]=pack.rows.find(r=>r[0]==='920002')
  const id='bj'+symbol
  const daily=[{day:'2026-12-24',open:String(previous),close:String(previous),high:String(previous),low:String(previous),volume:'6000'},
    {day:pack.date,open:String(open),close:String(close),high:String(high),low:String(low),volume:String(lots*100)}]
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.endsWith('quotes-a.json'))return Response.json(pack)
    if(url.includes('quotes.sina.cn'))return Response.json(daily)
    if(url.endsWith('qfq.js'))return new Response('var '+id+'qfq={"total":1,"data":[{"d":"1900-01-01","f":"1"}]}')
    return new Response(null,{status:503})
  })
  const res={setHeader(){},end(body){this.body=JSON.parse(body)}}
  const req={url:'/api/bars?id='+id,method:'GET'}
  await handler(req,res)
  assert.equal(res.statusCode,200)
  assert.equal(res.body.source,'新浪财经（复权因子）')
  assert.equal(Number(res.body.rows.at(-1)[2]),close)
  daily[1].volume='1'
  await handler(req,res)
  assert.equal(res.statusCode,503)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import {buildResearch,liveResearch} from '../site/research.js'

// Offline numerical fixtures never enter the published artifact.
function fixture(n=3, count=520) {
  const dates=[]
  for (let d=Date.UTC(2024,0,1); dates.length<count; d+=86400000) {
    if (new Date(d).getUTCDay()%6) dates.push(new Date(d).toISOString().slice(0,10))
  }
  const bars=id=>({
    id,name:id,source:'test',dates:[...dates],close:dates.map(()=>16),volume:dates.map(()=>100),
    partial:false,asOf:dates.at(-1),change:0
  })
  return {
    stocks:Array.from({length:n},(_,i)=>({...bars('sh'+(600000+i)),industry:String(Math.floor(i/5))})),
    indices:[bars('sh000001')], failed:[]
  }
}
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10, a+' != '+b)

test('ranks match average percentiles, opening drawdown is included, volume excludes today',()=>{
  const feed=fixture(3,251)
  feed.stocks[0].close.fill(8,1)
  feed.stocks[1].close[250]=20
  feed.stocks[1].volume[250]=400
  const data=buildResearch(feed)
  assert.equal(data.mode,'ashare')
  assert.equal(data.stocks[0].symbol,'600001')
  const [winner,falling,flat]=data.stocks
  near(winner.volume_ratio,4)
  near(winner.mom_20d,.25)
  near(winner.mom_60d,.25)
  near(winner.rsi_14,100)
  near(winner.vol_20d,Math.sqrt(19)*.25/20)
  near(winner.final_score,.80)
  near(falling.max_drawdown_250d,.50)
  near(falling.final_score,.50)
  near(flat.final_score,falling.final_score)
  assert.equal(flat.rsi_14,50)
  assert.equal(falling.rsi_14,0)
  assert.equal(data.indices[0].values,data.indices[0].close)
  assert.equal(feed.stocks[0].weight,undefined)
})

test('research excludes partial bars but keeps them in quote and chart arrays',()=>{
  const feed=fixture()
  const before=buildResearch(feed)
  const nextDay=new Date(Date.parse(before.date)+3*86400000).toISOString().slice(0,10)
  for (const s of [...feed.stocks,...feed.indices]) {
    s.dates.push(nextDay)
    s.close.push(32)
    s.volume.push(310)
    s.partial=true
    s.asOf=nextDay+' 10:12:13'
  }
  const after=buildResearch(feed)
  assert.equal(after.date,nextDay)
  assert.equal(after.completed_date,before.date)
  assert.equal(after.stocks[0].close.at(-1),32)
  assert.equal(after.stocks[0].volume_ratio,1)
  assert.equal(after.stocks[0].mom_20d,0)
  assert.deepEqual(after.backtest,before.backtest)
})

test('a lagging intraday index cannot displace a verified close for the same session',()=>{
  const feed=fixture()
  const index=feed.indices[0]
  const date=index.asOf
  index.asOf=date+' 15:00:00'
  feed.indices.unshift({...index,id:'sz399001',partial:true,asOf:date+' 14:59:59'})
  feed.stocks[0].partial=true
  feed.stocks[0].asOf=date+' 14:59:58'
  const report=buildResearch(feed)
  assert.equal(report.partial,false)
  assert.equal(report.completed_date,date)
  assert.deepEqual(report.indices.map(i=>i.id),['sh000001'])
  assert.deepEqual(report.failed,['sz399001',feed.stocks[0].id])
  assert.equal(report.stocks.length,2)
})

test('every session in the 250-day drawdown window must be present and traded',()=>{
  const feed=fixture(5)
  for (const key of ['dates','close','volume']) feed.stocks[0][key].splice(-100,1)
  feed.stocks[1].volume[520-251]=0
  feed.stocks[2].volume[520-252]=0
  const report=buildResearch(feed)
  assert.deepEqual(report.failed,feed.stocks.slice(0,2).map(s=>s.id))
  assert.deepEqual(report.stocks.map(s=>s.id),feed.stocks.slice(2).map(s=>s.id))
  assert.deepEqual(report.backtest.symbols,['600003','600004'])
  for (const key of ['dates','volume','close']) feed.indices[0][key].splice(0,520-250)
  assert.throws(()=>buildResearch(feed),/基准指数.*251/)
})

test('reject stale, malformed and gapped series, with no price filling or stale index fallback',()=>{
  const feed=fixture(7)
  const stale={...feed.indices[0],id:'sz399001',dates:feed.indices[0].dates.slice(0,-1),
    close:feed.indices[0].close.slice(0,-1),asOf:feed.indices[0].dates.at(-2)}
  feed.indices.unshift(stale)
  feed.failed.push('sz000001')
  for (const key of ['dates','volume','close']) feed.stocks[0][key].pop()
  feed.stocks[0].asOf=feed.stocks[0].dates.at(-1)
  feed.stocks[1].volume[519]=0
  feed.stocks[2].close[12]=NaN
  feed.stocks[3].dates[2]=feed.stocks[3].dates[1]
  for (const key of ['dates','volume','close']) {
    feed.stocks[4][key].splice(499,1)
    feed.stocks[5][key].splice(3,1)
  }
  const data=buildResearch(feed)
  assert.deepEqual(data.indices.map(i=>i.id),['sh000001'])
  assert.deepEqual(data.failed,['sz000001','sz399001',...feed.stocks.slice(0,5).map(s=>s.id)])
  assert.equal(data.stocks[0].dates.length,519)
  assert.equal(data.backtest,null)
  assert.throws(()=>buildResearch({...feed,indices:[]}),/基准指数/)
  assert.throws(()=>buildResearch({...feed,stocks:[]}),/行情/)
})

test('industry and name caps leave unallocated cash if the pool is too narrow',()=>{
  for (const n of [2,8,25,30]) {
    const data=buildResearch(fixture(n))
    assert.ok(data.stocks.every(s=>s.weight>=0 && s.weight<=.05))
    const positions=data.stocks.filter(s=>s.weight>0)
    assert.equal(positions.length,Math.min(n-Math.floor(n/5),20))
    for (const sector of new Set(positions.map(s=>s.industry))) {
      assert.ok(positions.filter(s=>s.industry===sector).length<=4)
    }
    near(positions.length*.05+data.cash,1)
    assert.ok(data.backtest.top_n<n)
  }
})

test('Monday signal trades at next close, costs and out-of-sample opening loss reconcile',()=>{
  const feed=fixture()
  const a=feed.stocks[0]
  a.close.fill(17,60)
  a.close.fill(18,61)
  a.close.fill(19,62)
  const original=buildResearch(feed).backtest
  assert.equal(original.dates[0],a.dates[60])
  near(original.strategy[0],1)
  near(original.strategy[1],1-.0025)
  near(original.strategy[2],(1-.0025)*19/18)
  near(original.full.max_drawdown,.0025)
  const split=Math.floor(original.full.days*7/10)
  const start=60+split+1
  for (const s of feed.stocks) s.close.fill(s.close[start-1]*.75,start)
  const changed=buildResearch(feed).backtest
  assert.deepEqual(changed.strategy.slice(0,split+1),original.strategy.slice(0,split+1))
  assert.equal(changed.out_of_sample.days,changed.full.days-split)
  near(changed.out_of_sample.total_return,-.25)
  near(changed.out_of_sample.max_drawdown,.25)
  near(changed.strategy.at(-1)/changed.strategy[split]-1,changed.out_of_sample.total_return)
  assert.equal(changed.oos_passes_gate,false)
})

test('a live release requires at least 24 aligned names for both ranking and testing',()=>{
  assert.throws(()=>liveResearch(fixture(1)),/24/)
  const feed=fixture(24)
  assert.equal(liveResearch(feed).backtest.universe,24)
  feed.stocks[0].volume[1]=0
  assert.equal(liveResearch(feed).backtest,null)
  feed.stocks[0].volume[519]=0
  assert.throws(()=>liveResearch(feed),/24/)
})

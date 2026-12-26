import assert from 'node:assert/strict'
import test from 'node:test'
import {trainMarket} from '../scripts/alpha.mjs'

// Deterministic arithmetic fixtures only. The publication job never imports tests.
function market(n=32,length=180) {
  const calendar=[]
  for(let d=Date.UTC(2024,0,1);calendar.length<length;d+=86400000){
    const day=new Date(d)
    if(day.getUTCDay()%6)calendar.push(day.toISOString().slice(0,10))
  }
  const stocks=Array.from({length:n},(_,i)=>({
    id:['sh600','sz000','bj920'][i%3]+String(i+1).padStart(3,'0'),
    dates:[...calendar],
    close:calendar.map((_,t)=>10*(1+(i-n/2)/4000)**t),
    volume:calendar.map(()=>1000+i)
  }))
  return {calendar,stocks,benchmark:calendar.map((_,i)=>3000+i)}
}
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-10,x+' != '+y)
const train=feed=>trainMarket(feed)
const keys=['dates','close','volume']

test('learned ranks, additive contributions, window units and CSI 300 benchmark are reproducible',()=>{
  const data=market()
  const {model,scores,backtest:b}=train(data)
  assert.equal(model.asOf,data.calendar.at(-1))
  assert.equal(model.trainedThrough,data.calendar.at(-4))
  assert.equal(model.samples,model.trainingWeeks*data.stocks.length)
  assert.equal(scores.length,data.stocks.length)
  assert.equal(scores[0].id,data.stocks.at(-1).id)
  assert.equal(scores[0].score,100)
  assert.equal(scores.at(-1).score,0)
  near(scores[0].m20,(1+15/4000)**20-1)
  near(scores.at(-1).dd,1-(1-16/4000)**60)
  near(scores[0].vr,1)
  const signal=scores.map(s=>s.contributions.reduce((sum,n)=>sum+n,0))
  assert.ok(signal.every((s,i)=>!i||s<=signal[i-1]))
  assert.ok(signal[0]>0&&signal.at(-1)<0)
  const start=data.calendar.indexOf(b.dates[0])
  near(b.benchmark.at(-1),data.benchmark.at(-1)/data.benchmark[start])
  near(b.strategy[1],1/(1+.0025))
  near(b.strategy[2]/b.strategy[1],1+5.5/4000)
  near(b.holdings.reduce((n,s)=>n+s.weight,b.cash),1)
  near(b.out_of_sample.total_return,b.strategy.at(-1)/b.strategy.at(-1-b.out_of_sample.days)-1)
  assert.deepEqual(train({...data,stocks:data.stocks.reverse()}),{model,scores,backtest:b})
})

test('future prices, missing labels and late arrivals cannot revise prior decisions or NAV',()=>{
  const data=market()
  const prefix=market(32,137)
  const past=train(prefix)
  const cut=prefix.calendar.length
  for(let i=0;i<data.stocks.length;i++){
    const s=data.stocks[i]
    if(i===data.stocks.length-1)for(const key of keys)s[key].splice(cut)
    else s.close.fill(50-i,cut)
  }
  const changed=train(data)
  assert.deepEqual(changed.backtest.strategy.slice(0,past.backtest.strategy.length),past.backtest.strategy)
  assert.ok(changed.backtest.symbols.includes(data.stocks.at(-1).id.slice(2)))
  assert.ok(!changed.scores.some(s=>s.id===data.stocks.at(-1).id))
  const late=market()
  for(const key of keys)late.stocks.at(-1)[key].splice(0,100)
  const b=train(late).backtest
  assert.equal(b.minEligible,31)
  assert.equal(b.maxEligible,32)
  assert.equal(b.universe,32)
})

test('next-close gaps cannot fund buys or generate liquidation proceeds',()=>{
  const data=market()
  const b=train(data).backtest
  const first=data.calendar.indexOf(b.dates[0])
  const leader=data.stocks.at(-1)
  leader.volume[first+1]=0
  const skipped=train(data).backtest
  assert.equal(skipped.skippedBuys,1)
  near(skipped.strategy[1],1-.95*.0025)
  leader.volume[first+1]=1000
  leader.volume.fill(0,first+2)
  const stale=train(data).backtest
  assert.ok(stale.blockedSells>0)
  assert.equal(stale.stalePositions,1)
  const holding=stale.holdings.find(s=>s.id===leader.id)
  assert.equal(holding.stale,true)
  near(holding.weight*stale.strategy.at(-1),stale.strategy[1]/20)
  near(stale.holdings.reduce((n,s)=>n+s.weight,stale.cash),1)
  leader.volume[leader.volume.length-1]=1000
  const resumed=train(data).backtest
  const updated=resumed.holdings.find(s=>s.id===leader.id)
  near(updated.weight*resumed.strategy.at(-1),stale.strategy[1]/20*leader.close.at(-1)/leader.close[first+1])
  assert.equal(resumed.stalePositions,0)
})

test('sparse dates and zero volume suppress the affected signals, ties keep equal midranks',()=>{
  const data=market()
  const [a,b,c,d]=data.stocks
  for(const key of keys)a[key].splice(-61,1)
  b.volume[b.volume.length-62]=0
  c.volume[c.volume.length-1]=0
  d.volume[d.volume.length-1]*=3
  const {scores}=train(data)
  assert.equal(scores.length,data.stocks.length-2)
  assert.ok(!scores.some(s=>[a.id,c.id].includes(s.id)))
  near(scores.find(s=>s.id===d.id).vr,3)
  const fixed=market()
  for(const s of fixed.stocks)s.close.fill(10)
  const flat=train(fixed)
  assert.ok(flat.scores.every(s=>s.score===50&&s.contributions.every(c=>c===0)))
  near(flat.backtest.full.max_drawdown,1-1/(1+.0025))
})

test('invalid calendar, duplicate symbol or insufficient training history fails closed',()=>{
  const data=market()
  data.calendar[100]=data.calendar[99]
  assert.throws(()=>train(data),/Invalid/)
  const duplicate=market()
  duplicate.stocks.push(duplicate.stocks[0])
  assert.throws(()=>train(duplicate),/Invalid/)
  assert.throws(()=>train(market(10,70)),/Insufficient/)
})

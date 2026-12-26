import test from 'node:test'
import assert from 'node:assert/strict'
import {decodeStudy} from '../site/study.js'
import {latestRelease} from '../scripts/publications.mjs'
import api from '../api/study.mjs'
import quotes from '../site/quotes.json' with {type:'json'}

// Contract fixtures exercise the decoder only. No fixture can be used in a release.
function fixture(){
  const rows=quotes.rows.filter(r=>r.length===12).map(([symbol,name,letters,,,price])=>
    [symbol,name,letters,'腾讯财经',price,0,50,0,0,0,0,1,0,0,0,0,0])
  const calendar=[]
  for(let t=Date.parse(quotes.date);calendar.length<440;t-=86400000){
    const d=new Date(t)
    if(d.getUTCDay()%6)calendar.unshift(d.toISOString().slice(0,10))
  }
  const dates=calendar.slice(-301)
  const metrics={days:300,total_return:0,annual_return:0,annual_volatility:0,max_drawdown:0,sharpe:0,annual_turnover:0,win_rate:0}
  const model={features:['一','二','三','四','五'],method:'测试',coefficients:[0,0,0,0,0],horizon:5,asOf:quotes.date,
    samples:20000,ridge:.02,trainingWeeks:10,trainedThrough:calendar.at(-5)}
  const backtest={dates,strategy:dates.map(()=>1),benchmark:dates.map(()=>1),universe:rows.length,
    symbols:rows.map(r=>r[0]),holdings:[],cash:1,full:metrics,out_of_sample:{...metrics,days:90},
    rebalances:60,minEligible:4000,maxEligible:5000,skippedBuys:0,blockedSells:0,staleMarks:0,stalePositions:0,
    top_n:20,cost_bps:25,lookback:60,oos_passes_gate:false,assumptions:['一','二','三','四']}
  return {version:1,date:quotes.date,rows,calendar,model,backtest}
}
test('full-market decoding rejects inaccurate coverage, score, decision, NAV or holding claims',()=>{
  const p=fixture()
  const decode=()=>decodeStudy(p,Date.parse(quotes.date)+86400000)
  const book=decode()
  assert.equal(book.directoryDate,quotes.date)
  p.directoryDate=new Date(Date.parse(quotes.date)-7*86400000).toISOString().slice(0,10)
  assert.equal(decode().directoryDate,p.directoryDate)
  assert.equal(book.total,book.scores.length)
  assert.equal(book.scores.at(-1).rank,1)
  for(const [obj,key,value] of [
    [p,'directoryDate','2000-01-03'],[p,'rows',p.rows.slice(0,30)],[p.rows[0],6,101],[p.rows[1],0,p.rows[0][0]],
    [p.model,'trainingWeeks',0],[p.model,'coefficients',[0,0,0,0,null]],
    [p.backtest,'oos_passes_gate',true],[p.backtest,'minEligible',-1],[p.backtest.symbols,1,'000000'],
    [p.backtest.out_of_sample,'total_return',.1],[p.backtest,'cash',.9],[p.backtest.strategy,2,0]
  ]){
    const saved=obj[key]
    obj[key]=value
    assert.throws(decode,/校验/)
    obj[key]=saved
  }
})
test('one corrupt release slot does not discard the verified alternate or accept unknown routes',async t=>{
  const expected=fixture()
  t.mock.method(globalThis,'fetch',async url=>url.endsWith('-a.json')?new Response('{'):Response.json(expected))
  assert.equal((await latestRelease('study')).date,expected.date)
  await assert.rejects(latestRelease('arbitrary'),/Unknown/)
})
test('study API rejects unexpected methods and parameters before fetching',async()=>{
  for(const [method,url,code] of [['POST','/api/study',405],['GET','/api/study?symbol=1',400]]){
    const res={setHeader(){},end(){}}
    await api({method,url},res)
    assert.equal(res.statusCode,code)
  }
})

test('full and out-of-sample Sharpe and drawdown are verified against their own NAV intervals',()=>{
  const p=fixture(),b=p.backtest
  const decode=()=>decodeStudy(p,Date.parse(quotes.date)+86400000)
  b.strategy.fill(.5,1,210)
  b.strategy[211]=.75
  function defineMetrics(m,nonzero,drawdown){
    const avg=nonzero.reduce((sum,x)=>sum+x,0)/m.days
    const sd=Math.sqrt(nonzero.reduce((sum,x)=>sum+x*x,0)/m.days-avg**2)
    Object.assign(m,{max_drawdown:drawdown,annual_volatility:sd*Math.sqrt(252),
      sharpe:avg/sd*Math.sqrt(252),win_rate:nonzero.filter(r=>r>0).length/m.days})
  }
  defineMetrics(b.full,[-.5,1,-.25,1/3],.5)
  defineMetrics(b.out_of_sample,[-.25,1/3],.25)
  assert.doesNotThrow(decode)
  for(const m of [b.full,b.out_of_sample]){
    for(const field of ['sharpe','max_drawdown','annual_return','annual_volatility','win_rate']){
      const saved=m[field]
      m[field]+=.05
      assert.throws(decode,/收益指标/)
      m[field]=saved
    }
  }
})

test('percentiles use tie midranks and signal order allows only contribution rounding error',()=>{
  const p=fixture()
  const decode=()=>decodeStudy(p,Date.parse(quotes.date)+86400000)
  const first=p.rows[0],last=p.rows.at(-1)
  first[6]=100
  last[6]=0
  first[12]=.1
  last[12]=-.1
  p.rows[1][12]=5e-9
  const {scores}=decode()
  assert.equal(scores[0].rank,1)
  assert.equal(scores[1].rank,2)
  assert.equal(scores.at(-2).rank,2)
  assert.equal(scores.at(-1).rank,scores.length)
  p.rows[1][12]=6e-9
  assert.throws(decode,/贡献排序/)
  p.rows[1][12]=0
  first[12]=-.01
  assert.throws(decode,/贡献排序/)
  first[12]=.1
  first[6]=99.9
  assert.throws(decode,/评分百分位/)
})

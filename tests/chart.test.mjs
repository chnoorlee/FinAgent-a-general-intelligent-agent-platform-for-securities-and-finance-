import test from 'node:test'
import assert from 'node:assert/strict'
import {chart, chartHistory, movingAverage, sessionAverages, spark} from '../site/chart.js'

// Contract tests use a minimal SVG host. No browser, live quotes or storage required.
function mount(options,width=264) {
  const node=()=>({setAttribute(name,value){this[name]=value}})
  const cursor=node(), line=node(), circle=node()
  const tip={style:{},offsetWidth:145}
  cursor.querySelector=name=>name==='path'?line:circle
  const host={
    ...node(),clientWidth:width,clientHeight:220,
    querySelector:name=>name==='.tooltip'?tip:cursor
  }
  const dates=options.values.map((_,i)=>new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10))
  chart(host,{label:'收盘价',dates,...options})
  const key=key=>host.onkeydown({key,preventDefault(){}})
  return {host,tip,key}
}

test('moving averages use only complete trailing windows and retain precision',()=>{
  const prices=Object.freeze([3.32,3.33,3.34,3.35,3.37,99])
  const average=movingAverage(prices,5)
  assert.deepEqual(average.slice(0,4),[null,null,null,null])
  assert.ok(Math.abs(average[4]-3.342)<1e-12)
  assert.equal(average[4],movingAverage(prices.slice(0,5),5).at(-1))
  for(const gap of [null,undefined,NaN,Infinity,0,-1,'3.3']) {
    assert.deepEqual(movingAverage([3,5,gap,7,9],2),[null,4,null,null,8])
  }
  for(const invalid of [-1,0,1.5,Infinity])assert.throws(()=>movingAverage(prices,invalid),RangeError)
})

test('line and candle inspectors align both averages to history before the visible window',()=>{
  const history=Array.from({length:30},(_,i)=>i+1)
  const values=history.slice(-5)
  const candles={opens:values.map(v=>v-.25),highs:values.map(v=>v+1),lows:values.map(v=>v-1)}
  for(const mode of [{},candles]) {
    const {host,tip,key}=mount({...mode,history,values,volumes:values.map(n=>n*10000)})
    for(const period of [5,20]) {
      assert.ok(host.innerHTML.includes('data-ma="'+period+'"'))
      assert.ok(host.innerHTML.includes('stroke="var(--ma'+period+')"'))
    }
    assert.doesNotMatch(host.innerHTML,/NaN|Infinity|undefined/)
    key('Home')
    assert.match(host['aria-valuetext'],/MA5  24\.00，MA20  16\.50/)
    assert.match(tip.textContent,/MA5  24\.00\nMA20  16\.50/)
    assert.equal(tip.textContent.includes('开盘'),mode===candles)
    key('ArrowRight')
    assert.match(host['aria-valuetext'],/MA5  25\.00，MA20  17\.50/)
    key('End')
    assert.match(tip.textContent,/MA5  28\.00\nMA20  20\.50\n成交量  30\.00 万股/)
    assert.ok(parseFloat(tip.style.left)+tip.offsetWidth<=host.clientWidth)
    key('Escape')
    assert.equal(tip.hidden,true)
  }
})

test('missing earlier sessions leave a gap and never generate a padded average',()=>{
  const values=[10,11,12,13,14,15]
  const {host,key}=mount({values,history:[7,8,null,9,...values]})
  assert.doesNotMatch(host.innerHTML,/data-ma="20"|NaN|undefined/)
  key('Home')
  assert.doesNotMatch(host['aria-valuetext'],/MA/)
  key('End')
  assert.match(host['aria-valuetext'],/MA5  13\.00/)
})

test('overlays are opt-in, reject unrelated history and preserve backtest precision',()=>{
  const values=[1.003,1.013,1.048,1.021,1.055,1.113]
  for(const history of [undefined,values.slice(1),[...values,1.5]]) {
    const {host}=mount({values,history})
    assert.doesNotMatch(host.innerHTML,/data-ma=/)
    assert.match(host['aria-valuetext'],/收盘价  1\.11$/)
  }
  const {host}=mount({values,compare:values,second:'基准',digits:3})
  assert.match(host['aria-valuetext'],/基准  1\.113$/)
  assert.doesNotMatch(host.innerHTML,/data-ma=/)
  assert.doesNotMatch(spark([1,1,1]),/NaN|undefined|Infinity/)
})

test('one-year view checks earlier dates and suspensions against the benchmark',()=>{
  const calendar=Array.from({length:300},(_,i)=>i)
  const dates=calendar.filter(i=>i!==35)
  const stock={dates,close:dates.map(i=>i+1),volume:dates.map(i=>i===46?0:100)}
  const history=chartHistory(stock,calendar,250)
  assert.equal(history.length,270)
  assert.equal(history[5],null)
  assert.equal(history[16],null)
  assert.deepEqual(history.slice(-251),stock.close.slice(-251))
  const {host,key}=mount({history,values:stock.close.slice(-251)})
  key('Home')
  assert.doesNotMatch(host['aria-valuetext'],/MA/)
  key('ArrowRight')
  key('ArrowRight')
  assert.match(host['aria-valuetext'],/MA5  50\.00$/)
  for(let i=0;i<15;i++)key('ArrowRight')
  assert.match(host['aria-valuetext'],/MA20  57\.50$/)
})
test('desk projects session averages back onto printed bars and handles a newer quote',()=>{
  const stock={dates:[1,2,3,5,6,7,8,9,10],close:[1,2,3,5,6,7,8,9,10],volume:Array(9).fill(1)}
  const calendar=[1,2,3,4,5,6,7,8,9]
  const [five,twenty]=sessionAverages(stock,calendar)
  assert.deepEqual(five.points,[null,null,null,null,null,null,null,7,null])
  calendar.push(10)
  assert.equal(sessionAverages(stock,calendar)[0].points.at(-1),8)
  assert.ok(twenty.points.every(v=>v===null))
  stock.volume[7]=0
  assert.equal(sessionAverages(stock,calendar)[0].points.at(-1),null)
})

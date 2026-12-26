import {stockCode,ticker} from '../site/quotes.js'

// All offsets refer to completed benchmark sessions, never row numbers in sparse stock histories.
const lookback=60, horizon=5, warmupWeeks=6, ridge=.02, topN=20, costBps=25
const features=['20 日动量','60 日动量','20 日日波动率','60 日最大回撤','量比']
const size=features.length
const mean=values=>values.reduce((a,b)=>a+b,0)/values.length
const positive=x=>Number.isFinite(x)&&x>0
const invalid=()=>{throw Error('Invalid historical market input')}

function align(stock,index) {
  const {id,dates,close,volume}=stock
  if(typeof id!=='string'||!stockCode.test(id.slice(2))||ticker(id.slice(2))!==id||
    dates.length!==close.length||dates.length!==volume.length)invalid()
  const p=new Float64Array(index.size),v=new Float64Array(index.size)
  for(let i=0;i<dates.length;i++){
    if((i&&dates[i]<=dates[i-1])||!positive(close[i])||!Number.isFinite(volume[i])||volume[i]<0)invalid()
    const t=index.get(dates[i])
    if(t!==undefined&&volume[i]>0){
      p[t]=close[i]
      v[t]=volume[i]
    }
  }
  return {id,p,v}
}

function observe(stock,t) {
  const {p,v}=stock
  let peak=0,dd=0,sum=0,sum2=0,volumes=0
  for(let i=t-lookback;i<=t;i++){
    if(!p[i])return null
    peak=Math.max(peak,p[i])
    dd=Math.max(dd,1-p[i]/peak)
    if(i>t-20){
      const r=p[i]/p[i-1]-1
      sum+=r
      sum2+=r*r
      volumes+=v[i-1]
    }
  }
  const vol=Math.sqrt(Math.max(0,sum2/20-(sum/20)**2))
  const values=[p[t]/p[t-20]-1,p[t]/p[t-lookback]-1,vol,dd,v[t]/(volumes/20)]
  if(!values.every(Number.isFinite))invalid()
  return {stock,values,x:[]}
}

// Centered midranks in [-1, 1]. Equal values receive identical scores.
function ranks(rows,read,write) {
  const sorted=rows.slice().sort((a,b)=>read(a)-read(b))
  for(let i=0;i<sorted.length;){
    let end=i+1
    while(end<sorted.length&&read(sorted[i])===read(sorted[end]))end++
    const rank=(i+end-rows.length)/Math.max(1,rows.length-1)
    for(let j=i;j<end;j++)write(sorted[j],rank)
    i=end
  }
}

function crossSection(stocks,t) {
  const rows=[]
  for(const stock of stocks){
    const row=observe(stock,t)
    if(row)rows.push(row)
  }
  for(let i=0;i<size;i++)ranks(rows,row=>row.values[i],(row,r)=>{row.x[i]=r})
  return {t,rows}
}

// Accumulate only fully matured training pairs. A missing future label can
// remove a row from a later fit, never from the original trading decision.
function addLabels(fit,{t,rows},calendar) {
  const end=t+1+horizon
  const realized=rows.filter(({stock:{p}})=>p[t+1]&&p[end])
  if(realized.length<2)return
  ranks(realized,({stock:{p}})=>p[end]/p[t+1]-1,(row,r)=>{row.y=r})
  for(const {x,y} of realized){
    for(let i=0;i<size;i++){
      const normal=fit.normal[i]
      for(let j=0;j<size;j++)normal[j]+=x[i]*x[j]
      normal[size]+=x[i]*y
    }
  }
  fit.samples+=realized.length
  fit.weeks++
  fit.through=calendar[end]
}

// Solve (X'X + n λ I)β = X'y. Ridge makes this small system positive definite.
function solve(fit) {
  const a=fit.normal.map((row,i)=>{
    const copy=row.slice()
    copy[i]+=fit.samples*ridge
    return copy
  })
  for(let k=0;k<size;k++){
    const d=a[k][k]
    for(let j=k;j<=size;j++)a[k][j]/=d
    for(let i=0;i<size;i++){
      if(i===k)continue
      const scale=a[i][k]
      for(let j=k;j<=size;j++)a[i][j]-=scale*a[k][j]
    }
  }
  return a.map(row=>row[size])
}

function predict(rows,coefficients) {
  for(const row of rows){
    row.contributions=row.x.map((x,i)=>x*coefficients[i])
    row.signal=row.contributions.reduce((a,b)=>a+b,0)
  }
  rows.sort((a,b)=>b.signal-a.signal||a.stock.id.localeCompare(b.stock.id))
}

function statistics(path,turnovers,start) {
  const values=path.slice(start)
  let peak=values[0],dd=0
  const returns=[]
  for(let i=1;i<values.length;i++){
    peak=Math.max(peak,values[i])
    dd=Math.max(dd,1-values[i]/peak)
    returns.push(values[i]/values[i-1]-1)
  }
  const days=returns.length,ratio=values.at(-1)/values[0]
  const avg=mean(returns),sd=Math.sqrt(mean(returns.map(r=>(r-avg)**2)))
  return {
    days,total_return:ratio-1,annual_return:ratio**(252/days)-1,
    annual_volatility:sd*Math.sqrt(252),sharpe:sd>1e-12?avg/sd*Math.sqrt(252):0,
    max_drawdown:dd,win_rate:returns.filter(r=>r>0).length/days,
    annual_turnover:mean(turnovers.slice(start))*252
  }
}

// Value positions at the close before rebalancing. No print means no fill
// and no released cash. A resumed holding earns the move since its last mark.
function replay(calendar,indexPrices,signals,symbols) {
  const start=signals.keys().next().value
  if(start===undefined||calendar.length-start<6)throw Error('Insufficient sessions for walk-forward evaluation')
  const dates=calendar.slice(start)
  const strategy=[1],turnovers=[],positions=new Map(),cost=costBps/10000
  const benchmark=indexPrices.slice(start).map(x=>x/indexPrices[start])
  let cash=1,skippedBuys=0,blockedSells=0,staleMarks=0
  const total=()=>cash+[...positions.values()].reduce((sum,pos)=>sum+pos.value,0)
  for(let t=start+1;t<calendar.length;t++){
    for(const [s,pos] of positions){
      if(!s.p[t]){staleMarks++;continue}
      pos.value*=s.p[t]/pos.mark
      pos.mark=s.p[t]
    }
    const before=total(),signal=signals.get(t-1)
    let turnover=0
    if(signal){
      const target=before/topN
      for(const [s,pos] of positions){
        const keep=signal.leaders.has(s)?target:0
        if(pos.value<=keep)continue
        if(!s.p[t]){blockedSells++;continue}
        const sale=pos.value-keep
        turnover+=sale
        cash+=sale*(1-cost)
        if(keep===0)positions.delete(s)
        else pos.value=keep
      }
      const orders=[]
      for(const s of signal.leaders){
        const current=positions.get(s)?.value||0
        if(current>=target)continue
        if(!s.p[t]){skippedBuys++;continue}
        orders.push({s,current,buy:target-current})
      }
      const demand=orders.reduce((sum,order)=>sum+order.buy,0)
      const allocation=Math.min(demand,cash/(1+cost))
      if(allocation>0){
        for(const {s,current,buy} of orders){
          positions.set(s,{value:current+buy*(allocation/demand),mark:s.p[t]})
        }
        turnover+=allocation
        cash=Math.max(0,cash-allocation*(1+cost))
      }
    }
    turnovers.push(turnover/before)
    strategy.push(total())
  }
  const full=statistics(strategy,turnovers,0)
  const oos=statistics(strategy,turnovers,Math.floor(full.days*.7))
  const last=calendar.length-1
  const holdings=[...positions].map(([s,pos])=>({id:s.id,weight:pos.value/strategy.at(-1),stale:!s.p[last]}))
  const eligible=[...signals.values()].map(s=>s.count)
  return {
    dates,strategy,benchmark,full,out_of_sample:oos,
    oos_passes_gate:oos.days>=120&&oos.sharpe>=.8&&oos.max_drawdown<=.2&&oos.total_return>0,
    top_n:topN,lookback,cost_bps:costBps,rebalance:'weekly',symbols:[...symbols].sort(),universe:symbols.size,
    minEligible:Math.min(...eligible),maxEligible:Math.max(...eligible),rebalances:signals.size,
    skippedBuys,blockedSells,staleMarks,stalePositions:holdings.filter(h=>h.stale).length,
    holdings,cash:cash/strategy.at(-1),
    assumptions:[
      '每周首个交易日收盘后，使用当时已兑现的五日收益排名训练岭回归。仅用截至当日连续 61 个交易日有成交的股票，按模型信号选前 20 只，同分按代码排序。下一交易日收盘调仓，每只目标 5%。',
      '买卖各计 25 个基点成本，含滑点。缺成交时跳过买入，持仓按末次成交收盘价估值并冻结，恢复成交后才重新计价或调仓。可用资金不足时按比例缩减买入。现金不计息，期末按市值计价。',
      '基准为沪深 300 价格指数。最后 30% 的持有日作为滚动样本外区间，模型仍按周用已兑现结果更新。夏普比率按 252 日年化，无风险利率按零计。',
      '由当前可获取的股票目录和前复权日线回溯，存在幸存者偏差和复权修订影响。未还原退市历史、涨跌停排队、手数、冲击成本或实际成交能力。缺失价格可能低估风险。历史表现不代表未来收益。'
    ]
  }
}

export function trainMarket({calendar,stocks,benchmark}) {
  const index=new Map(),week=[]
  if(calendar.length!==benchmark.length||!benchmark.every(positive))invalid()
  for(const [i,d] of calendar.entries()){
    const date=new Date(d)
    if(!/^20\d\d-\d\d-\d\d$/.test(d)||!(date.getUTCDay()%6)||
       date.toISOString().slice(0,10)!==d||(i&&d<=calendar[i-1]))invalid()
    index.set(d,i)
    week.push(Math.floor((date.getTime()/86400000+3)/7))
  }
  const aligned=stocks.map(s=>align(s,index)).sort((a,b)=>a.id.localeCompare(b.id))
  if(new Set(aligned.map(s=>s.id)).size!==aligned.length)invalid()
  const fit={samples:0,weeks:0,normal:Array.from({length:size},()=>new Float64Array(size+1))}
  const pending=[],signals=new Map(),symbols=new Set()
  const last=calendar.length-1
  for(let t=lookback;t<=last;t++){
    if(t!==last&&week[t]===week[t-1])continue
    while(pending.length&&pending[0].t+1+horizon<=t)addLabels(fit,pending.shift(),calendar)
    const sample=crossSection(aligned,t)
    if(t!==last)pending.push(sample)
    if(fit.weeks<warmupWeeks||sample.rows.length<2)continue
    const coefficients=solve(fit)
    predict(sample.rows,coefficients)
    if(t!==last){
      for(const {stock} of sample.rows)symbols.add(stock.id.slice(2))
      const leaders=new Set(sample.rows.slice(0,topN).map(row=>row.stock))
      signals.set(t,{leaders,count:sample.rows.length})
      continue
    }
    ranks(sample.rows,row=>row.signal,(row,r)=>{row.score=50*(1+r)})
    const scores=sample.rows.map(({stock,score,values:[m20,m60,vol,dd,vr],contributions})=>
      ({id:stock.id,score,m20,m60,vol,dd,vr,contributions}))
    const model={
      method:'滚动训练的横截面岭回归',features:[...features],coefficients,
      asOf:calendar[t],trainedThrough:fit.through,samples:fit.samples,trainingWeeks:fit.weeks,horizon,ridge
    }
    return {scores,model,backtest:replay(calendar,benchmark,signals,symbols)}
  }
  throw Error('Insufficient historical labels or latest cross section')
}

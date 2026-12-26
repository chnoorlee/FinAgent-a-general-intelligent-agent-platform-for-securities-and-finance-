import {ticker,validIdentity,recentDirectory} from './quotes.js'

function check(ok,field){
  if(!ok)throw Error('全市场研究校验未通过 · '+field)
}
function tradingDate(d){
  if(typeof d!=='string'||!/^20\d\d-\d\d-\d\d$/.test(d))return false
  const day=new Date(d)
  return !!(day.getUTCDay()%6) && day.toISOString().slice(0,10)===d
}
const numeric=(a,n)=>Array.isArray(a)&&a.length===n&&a.every(Number.isFinite)
const copy=s=>typeof s==='string'&&s.length>0&&s.length<=600&&!/[<>&"\u0000-\u001F]/.test(s)
// The first close of each interval is the base for its first return and its own peak.
function validMetrics(v,path,start){
  const days=path.length-1-start
  if(v?.days!==days||!Number.isFinite(v.annual_turnover)||v.annual_turnover<0)return false
  let peak=path[start],drawdown=0
  const returns=[]
  for(let i=start+1;i<path.length;i++){
    peak=Math.max(peak,path[i])
    drawdown=Math.max(drawdown,1-path[i]/peak)
    returns.push(path[i]/path[i-1]-1)
  }
  const ratio=path.at(-1)/path[start]
  const avg=returns.reduce((a,r)=>a+r,0)/days
  const sd=Math.sqrt(returns.reduce((a,r)=>a+(r-avg)**2,0)/days)
  const derived={
    total_return:ratio-1,annual_return:ratio**(252/days)-1,
    annual_volatility:sd*Math.sqrt(252),sharpe:sd>1e-12?avg/sd*Math.sqrt(252):0,
    max_drawdown:drawdown,win_rate:returns.filter(r=>r>0).length/days
  }
  return Object.entries(derived).every(([k,x])=>Number.isFinite(v[k])&&Math.abs(v[k]-x)<=1e-9)
}

function checkRanks(scores){
  scores.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id))
  const n=scores.length
  let priorMin=Infinity
  for(let i=0;i<n;){
    let end=i,low=Infinity,high=-Infinity
    while(end<n&&scores[end].score===scores[i].score){
      const s=scores[end++]
      const signal=s.contributions.reduce((sum,x)=>sum+x,0)
      low=Math.min(low,signal)
      high=Math.max(high,signal)
      s.rank=i+1
    }
    const midrank=50*(1+(n-i-end)/(n-1))
    check(Math.abs(scores[i].score-midrank)<=1e-9,'评分百分位')
    // Each sum has five terms rounded to nine decimals. Two sums can differ by 5e-9.
    check(high-low<=5.1e-9&&high-priorMin<=5.1e-9,'贡献排序')
    priorMin=Math.min(priorMin,low)
    i=end
  }
}
export function decodeStudy(p,now=Date.now()){
  const {date,calendar,rows,model:m,backtest:b}=p||{}
  check(p?.version===1&&tradingDate(date)&&Date.parse(date+'T15:00:00+08:00')<=now,'收盘日期')
  const directoryDate=p.directoryDate===undefined?date:p.directoryDate
  check(recentDirectory(directoryDate,date),'目录日期')
  check(Array.isArray(calendar)&&calendar.length>=440&&calendar.length<=520&&calendar.at(-1)===date&&
    calendar.every((d,i)=>tradingDate(d)&&(!i||d>calendar[i-1])),'交易日历')
  check(Array.isArray(rows)&&rows.length>=5000&&rows.length<=12000,'股票目录')
  check(Array.isArray(m?.features)&&m.features.length===5&&m.features.every(copy)&&copy(m.method)
    &&numeric(m.coefficients,5)&&m.horizon===5&&m.asOf===date&&Number.isFinite(m.ridge)&&m.ridge>0
    &&Number.isSafeInteger(m.trainingWeeks)&&m.trainingWeeks>=6&&Number.isSafeInteger(m.samples)&&m.samples>10000&&calendar.includes(m.trainedThrough),'训练集')
  const days=b?.dates?.length-1
  check(Array.isArray(b?.dates)&&days>=100&&days<calendar.length&&b.dates.every((v,i)=>v===calendar.at(i-days-1))
    &&Number.isSafeInteger(b.universe)&&b.universe>=3000&&b.universe<=rows.length
    &&b.top_n===20&&b.cost_bps===25&&b.lookback===60&&typeof b.oos_passes_gate==='boolean'
    &&Array.isArray(b.assumptions)&&b.assumptions.length===4&&b.assumptions.every(copy),'回测设置')
  check(['rebalances','minEligible','maxEligible','skippedBuys','blockedSells','stalePositions','staleMarks']
    .every(k=>Number.isSafeInteger(b[k])&&b[k]>=0)&&b.minEligible<=b.maxEligible&&b.maxEligible<=b.universe,'调仓统计')
  for(const line of [b.strategy,b.benchmark])check(numeric(line,days+1)&&line[0]===1&&line.every(v=>v>0),'净值')
  check(validMetrics(b.full,b.strategy,0)&&validMetrics(b.out_of_sample,b.strategy,Math.floor(days*.7)),'收益指标')
  const oos=b.out_of_sample
  check(b.oos_passes_gate===(oos.days>=120&&oos.sharpe>=.8&&oos.max_drawdown<=.2&&oos.total_return>0),'样本外检验')
  const scores=[],missing=[],byCode=new Map()
  const counts={sh:0,sz:0,bj:0}
  for(const row of rows){
    check(Array.isArray(row)&&validIdentity(row)&&!byCode.has(row[0]),'代码')
    const [symbol,name,letters,source,price,change,score,m20,m60,vol,dd,vr,...contributions]=row
    const id=ticker(symbol)
    const s={id,symbol,name,letters}
    if(row.length===4){
      check(['无成交','复权行情未通过校验','历史不足 61 日','近 61 个交易日存在缺口'].includes(source),'缺失原因')
      missing.push(Object.assign(s,{reason:source}))
    }else{
      check(['腾讯财经','东方财富','新浪财经（复权因子）'].includes(source)&&numeric(row.slice(4),13)&&price>0&&change>-1&&
        score>=0&&score<=100&&m20>-1&&m60>-1&&vol>=0&&dd>=0&&dd<=1&&vr>0,'模型输入')
      counts[id.slice(0,2)]++
      scores.push(Object.assign(s,{source,price,change,score,m20,m60,vol,dd,vr,contributions}))
    }
    byCode.set(symbol,s)
  }
  check(scores.length>=rows.length*.78&&counts.sh>=1550&&counts.sz>=1950&&counts.bj>=140,'跨市场覆盖')
  check(Array.isArray(b.symbols)&&b.symbols.length===b.universe&&b.symbols.every((code,i)=>
    byCode.has(code)&&(!i||code>b.symbols[i-1])),'回测成分')
  const eligible=new Set(b.symbols)
  check(Number.isFinite(b.cash)&&b.cash>=-1e-8&&b.cash<=1+1e-8&&Array.isArray(b.holdings)
    &&b.holdings.every(h=>typeof h?.id==='string'&&eligible.has(h.id.slice(2))&&ticker(h.id.slice(2))===h.id
      &&Number.isFinite(h.weight)&&h.weight>0&&typeof h.stale==='boolean')
    &&new Set(b.holdings.map(s=>s.id)).size===b.holdings.length
    &&b.holdings.filter(h=>h.stale).length===b.stalePositions
    &&Math.abs(b.holdings.reduce((sum,h)=>sum+h.weight,b.cash)-1)<1e-6,'回测持仓')
  checkRanks(scores)
  return {date,directoryDate,calendar,total:rows.length,model:m,backtest:b,byCode,scores,missing,counts}
}

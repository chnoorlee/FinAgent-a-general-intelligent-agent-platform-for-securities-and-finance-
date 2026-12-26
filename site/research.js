// The quote window includes intraday prices. Every research calculation uses closed bars only.
const limits = Object.freeze({symbol: 0.05, industry: 0.20})
const requiredBars = 251 // 250 daily returns including the initial close.
const mean = a => a.reduce((sum,x) => sum+x, 0) / a.length
const deviation = a => {
  const avg = mean(a)
  return Math.sqrt(mean(a.map(x => (x-avg)**2)))
}
const byId = (a,b) => a.id.localeCompare(b.id)
const symbolCode = /^(sh6\d{5}|sz[03]\d{5})$/
const indexCode = /^(sh000\d{3}|sz399\d{3})$/
function validSeries(s, stock) {
  if (!s || !(stock ? symbolCode : indexCode).test(s.id) || typeof s.partial !== 'boolean') return false
  const {dates, close, volume} = s
  if (!Array.isArray(dates) || !Array.isArray(close) || dates.length !== close.length ||
      dates.length < (stock ? requiredBars : 2) + Number(s.partial) || !Number.isFinite(s.change)) return false
  if (![s.name, s.source, ...(stock ? [s.industry] : [])].every(v => typeof v === 'string' && v.trim())) return false
  if (stock && (!Array.isArray(volume) || volume.length !== dates.length)) return false
  for (let i=0; i<dates.length; i++) {
    const d = dates[i]
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !Number.isFinite(Date.parse(d)) ||
        new Date(d).toISOString().slice(0,10) !== d || (i && d <= dates[i-1])) return false
    if (!Number.isFinite(close[i]) || close[i] <= 0) return false
    if (stock && (!Number.isFinite(volume[i]) || volume[i] < 0)) return false
  }
  return typeof s.asOf === 'string' && s.asOf.slice(0,10) === dates.at(-1)
}

function drawdown(prices) {
  let peak = prices[0], worst = 0
  for (const p of prices) {
    peak = Math.max(peak,p)
    worst = Math.max(worst,1-p/peak)
  }
  return worst
}

function rsi(prices) {
  let gain=0, loss=0
  for (let i=1; i<prices.length; i++) {
    const delta = prices[i]-prices[i-1]
    const alpha = i===1 ? 1 : 1/14
    gain += alpha*(Math.max(0,delta)-gain)
    loss += alpha*(Math.max(0,-delta)-loss)
  }
  return gain+loss ? 100*gain/(gain+loss) : 50
}

function metrics(s, end) {
  const p = s.close.slice(0,end)
  const recent = p.slice(-21)
  const daily = recent.slice(1).map((v,i) => v/recent[i]-1)
  return {
    ...s, symbol:s.id.slice(2), decision_id:'A-'+s.dates[end-1]+'-'+s.id,
    mom_20d:p.at(-1)/p.at(-21)-1, mom_60d:p.at(-1)/p.at(-61)-1,
    vol_20d:deviation(daily), max_drawdown_250d:drawdown(p.slice(-requiredBars)),
    volume_ratio:s.volume[end-1]/mean(s.volume.slice(end-21,end-1)),
    rsi_14:rsi(p)
  }
}

function rank(stocks) {
  // Match pandas rank(pct=True) in daily.py, including the mean rank of ties.
  const percentile = (s,k) => {
    let below=0, equal=0
    for (const t of stocks) {
      if (t[k]<s[k]) below++
      if (t[k]===s[k]) equal++
    }
    return (below+(equal+1)/2)/stocks.length
  }
  for (const s of stocks) {
    s.mom_20d_rank = percentile(s,'mom_20d')
    s.mom_60d_rank = percentile(s,'mom_60d')
    s.vol_rank = 1-percentile(s,'vol_20d')
    const score = .45*s.mom_20d_rank + .35*s.mom_60d_rank + .20*s.vol_rank
    s.final_score = Number(score.toFixed(12))
    s.rating = s.final_score>=.8 ? 'A' : s.final_score>=.6 ? 'B' : s.final_score>=.4 ? 'C' : 'D'
  }
  stocks.sort((a,b) => b.final_score-a.final_score || byId(a,b))
}

function allocate(stocks) {
  const sectors=new Map(), vetoes=[]
  let count=0
  for (const s of stocks) {
    s.weight=0
    if (count===20) continue
    const held=sectors.get(s.industry) || 0
    if ((held+1)*limits.symbol>limits.industry) {
      vetoes.push({symbol:s.symbol, reason:'行业限额'})
      continue
    }
    s.weight=limits.symbol
    sectors.set(s.industry,held+1)
    count++
  }
  return {limits,vetoes,cash:(20-count)/20}
}

function performance(curve,turnovers,start,end) {
  // The opening point is a peak candidate, not a counted holding day.
  const values=curve.slice(start,end+1)
  const returns=values.slice(1).map((v,i)=>v/values[i]-1)
  const total=values.at(-1)/values[0]-1, sd=deviation(returns), days=returns.length
  return {
    days, total_return:total, annual_return:(1+total)**(252/days)-1,
    annual_volatility:sd*Math.sqrt(252), sharpe:sd>1e-12 ? mean(returns)/sd*Math.sqrt(252) : 0,
    max_drawdown:drawdown(values), win_rate:returns.filter(x=>x>0).length/days,
    annual_turnover:mean(turnovers.slice(start,end))*252
  }
}

// No forward fill or deletion of market sessions to accommodate a missing quote.
function tradedThroughout(s,calendar) {
  const offset=s.dates.length-Number(s.partial)-calendar.length
  return offset>=0 && calendar.every((d,i)=>s.dates[offset+i]===d && s.volume[offset+i]>0)
}

function backtest(stocks,calendar) {
  const lookback=60, cost_bps=25
  const pool=stocks.filter(s=>tradedThroughout(s,calendar)).sort(byId)
  if (pool.length<2) return null
  const n=pool.length, top_n=Math.max(1,Math.min(20,Math.floor(n/3)))
  const prices=pool.map(s=>{
    const end=s.dates.length-Number(s.partial)
    return s.close.slice(end-calendar.length,end)
  })
  const monday=d=>new Date(d).getUTCDay()===1
  const first=calendar.findIndex((d,i)=>i>=lookback && monday(d))
  if (first===-1 || calendar.length-first<3) return null
  const strategy=[1], benchmark=[1], turnovers=[]
  let weights=pool.map(()=>0)
  for (let i=first+1; i<calendar.length; i++) {
    const changes=prices.map(p=>p[i]/p[i-1]-1)
    const gross=1+changes.reduce((r,v,j)=>r+weights[j]*v,0)
    weights=weights.map((w,j)=>w*(1+changes[j])/gross)
    let turnover=0
    // A signal observed at yesterday's close can trade only at today's close.
    if (monday(calendar[i-1])) {
      const momentum=prices.map(p=>p[i-1]/p[i-1-lookback]-1)
      const leaders=momentum.map((_,j)=>j).sort((a,b)=>momentum[b]-momentum[a] || a-b).slice(0,top_n)
      const target=weights.map((_,j)=>leaders.includes(j) ? 1/top_n : 0)
      turnover=target.reduce((v,w,j)=>v+Math.abs(w-weights[j]),0)
      weights=target
    }
    turnovers.push(turnover)
    strategy.push(strategy.at(-1)*gross*(1-turnover*cost_bps/10000))
    benchmark.push(benchmark.at(-1)*(1+mean(changes)))
  }
  const days=turnovers.length, split=Math.floor(days*7/10)
  const oos=performance(strategy,turnovers,split,days)
  return {
    dates:calendar.slice(first), strategy, benchmark, top_n, lookback, cost_bps,
    universe:n, symbols:pool.map(s=>s.symbol), rebalance:'weekly',
    full:performance(strategy,turnovers,0,days), out_of_sample:oos,
    oos_passes_gate:oos.days>=120 && oos.sharpe>=.8 && oos.max_drawdown<=.20 && oos.total_return>0,
    assumptions:[
      '取前复权日线与基准交易日完整对齐的 '+n+' 只股票。每逢周一收盘按近 60 日涨幅选前 '+top_n+' 只，在下一交易日收盘等权调仓，期间权重随价格变动。周一休市则跳过该周。',
      '按买卖总额计入单边交易成本 15 个基点及滑点 10 个基点。基准为同一股票池每日等权、不扣成本。预热期不计入收益，前 70% 持有日为样本内，其余为样本外。',
      '采用当前股票池，存在幸存者偏差。前复权历史价格会随分红送转回溯调整，未保存当日数据版本。未计涨跌停、流动性和实际成交限制。历史测算独立于当日评分与研究组合，不能保证未来收益。'
    ]
  }
}

export function buildResearch({stocks,indices,failed=[]}) {
  const rejected=new Set(failed)
  const unique=new Set()
  function accept(s,stock) {
    if (!validSeries(s,stock) || unique.has(s.id)) {
      if (typeof s?.id==='string') rejected.add(s.id)
      return false
    }
    unique.add(s.id)
    return true
  }
  const valid=indices.filter(i=>accept(i,false))
  if (!valid.length) throw new Error('缺少可核对交易日期的基准指数。')
  const date=valid.map(i=>i.dates.at(-1)).sort().at(-1)
  // A delayed intraday index must not displace an available close for the latest date.
  const partial=!valid.some(i=>i.dates.at(-1)===date && !i.partial)
  const current=s=>{
    if (s.dates.at(-1)===date && s.partial===partial) return true
    rejected.add(s.id)
    return false
  }
  const benchmarks=valid.filter(current).map(i=>({...i,values:i.close}))
  const dates=benchmarks.reduce((a,b)=>a.length>=b.dates.length ? a : b.dates,[])
  const calendar=dates.slice(0,dates.length-Number(partial))
  if (calendar.length<requiredBars) throw new Error('基准指数不足 '+requiredBars+' 个已收盘交易日，无法核对回撤区间。')
  const recent=calendar.slice(-requiredBars)
  const rows=[]
  for (const s of stocks) {
    if (!accept(s,true) || !current(s)) continue
    const end=s.dates.length-Number(partial)
    if (!tradedThroughout(s,recent) || s.volume.at(-1)<=0) {
      rejected.add(s.id)
      continue
    }
    rows.push(metrics(s,end))
  }
  if (!rows.length) throw new Error('没有与基准日期一致且历史完整的股票行情。')
  rank(rows)
  return {
    mode:'ashare', date, partial, completed_date:calendar.at(-1), dates,
    stocks:rows, indices:benchmarks, universe:rows.length, failed:[...rejected],
    ...allocate(rows), backtest:backtest(rows,calendar)
  }
}

// Only publish comparable rankings when at least 80% of the 30-name universe is present.
export function liveResearch(market) {
  const data=buildResearch(market)
  if(data.stocks.length<24)throw new Error('有效样本不足 24 只，暂停评分。')
  if(data.backtest?.universe<24)data.backtest=null
  return data
}

// The browser re-computes the exact input vector before attaching an AI observation.
// The first four fields are basis points; the last is volume relative to the prior 20 days × 100.
export function inputFacts(s) {
  const {mom_20d,mom_60d,vol_20d,max_drawdown_250d,volume_ratio}=s
  return [mom_20d,mom_60d,vol_20d,max_drawdown_250d,volume_ratio]
    .map((v,i)=>Number.isFinite(v) ? Math.round(v*(i===4 ? 100 : 10000)) : NaN)
}

const record = x => x !== null && typeof x==='object' && !Array.isArray(x)
export const validFacts = a => Array.isArray(a) && a.length===5 && a.every(Number.isSafeInteger)
  && a[0]>=-10000 && a[1]>=-10000 && a[2]>=0 && a[3]>=0 && a[3]<=10000 && a[4]>=0

// No trading directions, price projections, external events, links, markup or figures.
function narrative(text,limit) {
  return typeof text==='string' && text.length>=6 && text.length<=limit
    && /^[\p{Script=Han}，。；、：]+$/u.test(text)
    && !/[零〇二三四五六七八九十百千万亿倍元壹贰叁肆伍陆柒捌玖拾佰仟]|[一两][成份日个点次月年周股手家只]|买|卖|做多|做空|仓位|建仓|持仓|减仓|加仓|止盈|止损|建议|推荐|回报|目标价|保证|必然|预期|预计|预测|未来|消息|财报|政策|新闻|主力|资金|业绩|利好|利空/.test(text)
}

// Check direct directional claims. This is deliberately narrower than a full language parser.
function observation(text,[near,medium,,,volume]) {
  if (!narrative(text,96)) return false
  const both=text.match(/近月(?:与|和|及|、)近季(?:均|皆|都)(上涨|下跌)/)
  if (both && (both[1]==='上涨' ? Math.min(near,medium)<=0 : Math.max(near,medium)>=0)) return false
  for (const [,period,move] of text.matchAll(/(近月|近季)(?:仍|小幅|大幅|明显|略有|整体|累计)*(上涨|走高|上行|收涨|微涨|下跌|走低|下行|收跌|微跌)/g)) {
    const value=period==='近月' ? near : medium
    if (/上涨|走高|上行|收涨|微涨/.test(move) ? value<=0 : value>=0) return false
  }
  return !(volume<=100 && /放量|成交量(?:明显|略|显著)?高于/.test(text))
    && !(volume>=100 && /缩量|成交量(?:明显|略|显著)?低于/.test(text))
}

export function validateBrief(b) {
  if (!record(b) || Object.keys(b).sort().join()!=='date,facts,generatedAt,model,risk,stocks,summary'
      || b.model!=='deepseek-flash' || typeof b.date!=='string' || !/^20\d\d-\d\d-\d\d$/.test(b.date)
      || !Number.isFinite(Date.parse(b.date)) || new Date(b.date).toISOString().slice(0,10)!==b.date
      || new Date(b.date).getUTCDay()%6===0 || typeof b.generatedAt!=='string'
      || !Number.isFinite(Date.parse(b.generatedAt)) || new Date(b.generatedAt).toISOString()!==b.generatedAt
      || Date.parse(b.generatedAt)<Date.parse(b.date+'T15:00:00+08:00')
      || !narrative(b.summary,180) || !narrative(b.risk,180)
      || !record(b.facts) || !record(b.stocks)) return false
  const ids=Object.keys(b.stocks)
  return ids.length>=24 && ids.length<=30 && ids.length===Object.keys(b.facts).length
    && ids.every(id=>/^(sh6\d{5}|sz[03]\d{5})$/.test(id) && Object.hasOwn(b.facts,id)
      && validFacts(b.facts[id]) && observation(b.stocks[id],b.facts[id]))
}

function sameFeatures(b,s) {
  return Boolean(s && Object.hasOwn(b.facts,s.id) && inputFacts(s).every((v,i)=>v===b.facts[s.id][i]))
}

export function matchesStock(b,data,stock) {
  return validateBrief(b) && data?.mode==='ashare' && b.date===data.completed_date && sameFeatures(b,stock)
}

export function matchesBrief(b,data) {
  return validateBrief(b) && data?.mode==='ashare' && b.date===data.completed_date
    && Array.isArray(data.stocks) && data.stocks.length===Object.keys(b.stocks).length
    && new Set(data.stocks.map(s=>s?.id)).size===data.stocks.length
    && data.stocks.every(s=>sameFeatures(b,s))
}

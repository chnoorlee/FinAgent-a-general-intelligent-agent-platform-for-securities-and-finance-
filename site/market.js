// Fixed research coverage, not an exchange index or recommendation list.
export const universe = [
  ['sh600519','食品饮料','贵州茅台'], ['sz000858','食品饮料','五粮液'], ['sh600887','食品饮料','伊利股份'],
  ['sz000001','银行','平安银行'], ['sh600036','银行','招商银行'], ['sh601398','银行','工商银行'],
  ['sh601318','非银金融','中国平安'], ['sh600030','非银金融','中信证券'], ['sh601601','非银金融','中国太保'],
  ['sz300750','电力设备','宁德时代'], ['sz300274','电力设备','阳光电源'], ['sh600406','电力设备','国电南瑞'],
  ['sz002594','汽车','比亚迪'], ['sh600104','汽车','上汽集团'], ['sh601633','汽车','长城汽车'],
  ['sz000333','家用电器','美的集团'], ['sz000651','家用电器','格力电器'], ['sh600690','家用电器','海尔智家'],
  ['sh600276','医药生物','恒瑞医药'], ['sz300760','医药生物','迈瑞医疗'], ['sz000538','医药生物','云南白药'],
  ['sz002475','电子','立讯精密'], ['sh600584','电子','长电科技'], ['sz000725','电子','京东方A'],
  ['sh600900','公用事业','长江电力'], ['sh600886','公用事业','国投电力'], ['sh600011','公用事业','华能国际'],
  ['sh601899','有色金属','紫金矿业'], ['sh600585','建筑材料','海螺水泥'], ['sh600028','石油石化','中国石化']
].map(([id,industry,shortName]) => ({id,industry,shortName}))

export const benchmarks = [
  ['sh000001','上证指数'], ['sz399001','深证成指'], ['sz399006','创业板指'], ['sh000300','沪深300']
].map(([id,name]) => ({id,name}))

const history = 520
const dayMs = 86_400_000
const pending = new Map()
const isBenchmark = id => benchmarks.some(item => item.id === id)
const isStock = id => /^(?:sh(?:60|68)|sz(?:00|30))\d{4}$/.test(id)

function check(ok) {
  if (!ok) throw new Error('行情校验未通过')
}

function decimal(value) {
  check(typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value))
  const n = Number(value)
  check(Number.isFinite(n))
  return n
}

function readSeries(id, source, rawName, rows, previous, stamp) {
  check(typeof rawName === 'string' && Array.isArray(rows) && rows.length >= 2 && rows.length <= history)
  const name = rawName.normalize('NFKC').replace(/\s/g, '')
  check(/^[\p{Script=Han}A-Za-z0-9*][\p{Script=Han}A-Za-z0-9*.-]{0,23}$/u.test(name))

  const dates = [], opens = [], highs = [], lows = [], close = [], volume = []
  for (const row of rows) {
    check(Array.isArray(row) && row.length >= 6)
    const date = row[0]
    check(typeof date === 'string' && /^20\d\d-\d\d-\d\d$/.test(date) && date > (dates.at(-1) || ''))
    const session = new Date(date)
    check(session.getUTCDay() % 6 !== 0 && session.toISOString().slice(0,10) === date)
    const [open, price, high, low, lots] = row.slice(1,6).map(decimal)
    check(low > 0 && low <= Math.min(price,open) && high >= Math.max(price,open))
    // Both daily-bar feeds report volume in lots, the UI and research metrics use shares.
    const shares = Math.round(lots * 100)
    check(shares >= 0 && Number.isSafeInteger(shares) && Math.abs(shares - lots * 100) < 1e-5)
    dates.push(date)
    opens.push(open)
    highs.push(high)
    lows.push(low)
    close.push(price)
    volume.push(shares)
  }

  // Preserve older zero-volume sessions for the research window checks.
  check(volume.at(-1) > 0)
  const now = new Date(Date.now() + 8 * 3_600_000).toISOString()
  const day = dates.at(-1)
  const today = now.slice(0,10)
  const clock = now.slice(11,16)
  // Absolute sanity limit across Spring Festival. The portfolio separately aligns sessions.
  check(day <= today && Date.parse(today) - Date.parse(day) <= 14 * dayMs)
  const asOf = stamp || day
  check(asOf.startsWith(day) && previous > 0 && Number.isFinite(previous))
  if (stamp) check(Date.parse(stamp.replace(' ','T')+'+08:00') <= Date.now() + 300_000)
  check(day !== today || clock >= '09:25')
  // Allow five minutes for closing publication when the feed only supplies a date.
  // A timestamped intraday quote still pending after that window must fail over.
  const settling = day === today && clock < '15:05'
  const beforeClose = stamp && stamp.slice(11,16) < '15:00'
  check(!beforeClose || settling)
  const partial = stamp ? day === today && (clock < '15:00' || beforeClose) : settling
  const change = close.at(-1) / previous - 1
  check(Number.isFinite(change))
  return {id,name,source,dates,opens,highs,lows,close,volume,asOf,partial,change}
}

const pausedUntil=new Map()
function cooldown(origin) {
  let saved=0
  try {saved=Number(globalThis.sessionStorage?.getItem('finagent.retry.'+origin))||0}
  catch { /* Storage can be disabled. Maintain an in-memory limit. */ }
  return Math.max(pausedUntil.get(origin)||0,saved)
}
async function json(url) {
  const origin=new URL(url).origin
  check(cooldown(origin)<=Date.now())
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6000)
  try {
    const response = await fetch(url, {
      signal:controller.signal, credentials:'omit', cache:'no-store', redirect:'error', referrerPolicy:'no-referrer'
    })
    if(response.status===429) {
      const retry=response.headers.get('Retry-After')
      const until=retry && /^\d+$/.test(retry) ? Date.now()+Number(retry)*1000 : Date.parse(retry)
      const deadline=Math.max(cooldown(origin),Date.now()+60000,until||0)
      pausedUntil.set(origin,deadline)
      try {globalThis.sessionStorage?.setItem('finagent.retry.'+origin,String(deadline))}
      catch { /* The in-memory pause is already active. */ }
    }
    check(response.ok)
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

async function tencent(id) {
  const result = await json('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param='+id+',day,,,'+history+',qfq')
  const item = result.data?.[id]
  const qt = item?.qt?.[id]
  check(result.code === 0 && Array.isArray(qt) && qt[2] === id.slice(2))
  check(qt[0] === (id.startsWith('sh') ? '1' : '51'))
  const stamp = qt[30]
  check(typeof stamp === 'string' && /^\d{8}(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(stamp))
  const time = stamp.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3 $4:$5:$6')
  // Tencent returns "day" instead of "qfqday" for indices and periods with no adjustment.
  const rows = item.qfqday ?? item.day
  const data = readSeries(id, '腾讯财经', qt[1], rows, decimal(qt[4]), time)
  const price = decimal(qt[3])
  check(price > 0)
  if (Math.abs(data.close.at(-1) - price) >= .0051) {
    // Intraday snapshots can refresh ahead of the bar. Only the session date is known.
    check(data.partial)
    data.asOf = data.dates.at(-1)
  }
  return data
}

async function eastmoney(id) {
  const market = id.startsWith('sh') ? 1 : 0
  const url = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid='+market+'.'+id.slice(2)
    +'&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61'
    +'&klt=101&fqt=1&end=20500101&lmt='+history
  const {rc,data} = await json(url)
  check(rc === 0 && data?.market === market && data.code === id.slice(2) && Array.isArray(data.klines))
  const rows = data.klines.map(line=>line.split(','))
  const last = rows.at(-1)
  const previous = decimal(last[2]) - decimal(last[9])
  return readSeries(id, '东方财富', data.name, rows, previous)
}

export function loadBars(id, preferBackup=false) {
  if (typeof id !== 'string' || !(isBenchmark(id) || isStock(id))) {
    return Promise.reject(new Error('不支持的证券代码'))
  }
  if (!pending.has(id)) {
    const [primary,other]=preferBackup ? [eastmoney,tencent] : [tencent,eastmoney]
    pending.set(id, primary(id).catch(() => other(id)).finally(() => pending.delete(id)))
  }
  return pending.get(id)
}

export async function loadMarket({progress,queueMs=12000,spacing=0}={}) {
  const requests = [...benchmarks, ...universe]
  const results = []
  // Stop queuing work after a shared deadline. A fully unreachable source must
  // not multiply both network timeouts by all seven batches.
  const deadline = Date.now() + queueMs
  let cursor = 0, completed = 0, fallbacks = 0
  let nextRequest=Date.now()
  async function worker() {
    while (cursor < requests.length && Date.now() < deadline) {
      const slot = cursor++
      const item = requests[slot]
      if (spacing>0) {
        const wait=Math.max(0,nextRequest-Date.now())
        nextRequest=Math.max(Date.now(),nextRequest)+spacing
        if (wait) await new Promise(resolve=>setTimeout(resolve,wait))
        if (Date.now()>=deadline)break
      }
      // Without any index, there is no reference calendar for the research pool.
      if (benchmarks.every((_,i)=>results[i]===null)) break
      try {
        const bars = await loadBars(item.id, fallbacks>=2)
        if (bars.source==='东方财富') fallbacks++
        results[slot] = {...bars,...item}
      } catch {
        results[slot] = null
      }
      progress?.(++completed,requests.length)
    }
  }
  await Promise.all(Array.from({length: spacing ? 3 : 5}, worker))
  return {
    stocks: results.slice(benchmarks.length).filter(Boolean),
    indices: results.slice(0,benchmarks.length).filter(Boolean),
    failed: requests.filter((_,i) => !results[i]).map(item => item.id)
  }
}

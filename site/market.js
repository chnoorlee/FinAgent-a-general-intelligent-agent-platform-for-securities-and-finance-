import {stockCode,ticker} from './quotes.js'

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
const isStock = id => stockCode.test(id.slice(2)) && ticker(id.slice(2))===id
export const isSupportedTicker = id => typeof id==='string' && (isBenchmark(id) || isStock(id))
const exchangeCodes = {sh:'1', sz:'51', bj:'62'}
const ratioSource='新浪财经（复权因子）'
const rawSource='新浪财经 / 腾讯财经'
const canUseRaw = id => isStock(id) && !universe.some(item=>item.id===id)

function check(ok) {
  if (!ok) throw new Error('行情校验未通过')
}

function decimal(value) {
  check(typeof value === 'string' && value.length<=24 && /^-?\d+(\.\d+)?$/.test(value))
  const n = Number(value)
  check(Number.isFinite(n))
  return n
}

function readSeries(id, record) {
  const {source,name:rawName,rows,previous,stamp,price}=record
  const raw=source===rawSource
  check(record.id===id && (source==='腾讯财经' || source==='东方财富' || source===ratioSource || (raw && (canUseRaw(id)||id==='sh000300'))))
  if(source==='腾讯财经' || raw) {
    check(typeof stamp==='string' && /^20\d\d-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(stamp))
    check(Number.isFinite(price) && price>0)
  } else check(stamp===undefined && price===undefined)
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
    // Tencent STAR bars and Sina report shares. Other bar series use lots.
    const exact = raw || source===ratioSource || (source==='腾讯财经'&&id.startsWith('sh688')) ? lots : lots * 100
    const shares = Math.round(exact)
    check(shares >= 0 && Number.isSafeInteger(shares) && Math.abs(shares - exact) < 1e-5)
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
  let asOf = stamp || day
  check(asOf.startsWith(day) && previous > 0 && Number.isFinite(previous))
  if (stamp) check(Date.parse(stamp.replace(' ','T')+'+08:00') <= Date.now() + 300_000)
  check(day !== today || clock >= '09:25')
  // Allow five minutes for closing publication when the feed only supplies a date.
  // A timestamped intraday quote still pending after that window must fail over.
  const settling = day === today && clock < '15:05'
  const beforeClose = stamp && stamp.slice(11,16) < '15:00'
  check(!beforeClose || settling)
  const partial = stamp ? day === today && (clock < '15:00' || beforeClose) : settling
  if (stamp && Math.abs(close.at(-1)-price)>=.0051) {
    // Intraday snapshots can refresh ahead of the bar. Only the session date is known.
    check(partial)
    asOf=day
  }
  const change = close.at(-1) / previous - 1
  check(Number.isFinite(change))
  const result={id,name,source,dates,opens,highs,lows,close,volume,asOf,partial,change}
  if(raw){
    // Sina's series has no code or update time. Match its session and opening
    // print against the named quote, and only show the date on the series.
    check(Number.isFinite(record.open) && Math.abs(opens.at(-1)-record.open)<.0051)
    if(isStock(id))result.adjusted=false
    result.asOf=day
  }
  return result
}

const pausedUntil=new Map()
const failures=new Map()
function cooldown(origin) {
  let saved=0
  try {saved=Number(globalThis.sessionStorage?.getItem('finagent.retry.'+origin))||0}
  catch { /* Storage can be disabled. Maintain an in-memory limit. */ }
  return Math.max(pausedUntil.get(origin)||0,saved)
}
async function readBody(response,encoding) {
  const reader=response.body.getReader()
  const decoder=new TextDecoder(encoding,{fatal:true})
  let bytes=0, text=''
  try {
    while(true) {
      const {done,value}=await reader.read()
      if(done)break
      bytes+=value.byteLength
      check(bytes<=256*1024)
      text+=decoder.decode(value,{stream:true})
    }
    return text+decoder.decode()
  } finally {
    await reader.cancel().catch(()=>{})
  }
}
async function get(url,{hosted=false,encoding='utf-8',timeout=2500}={}) {
  const origin=new URL(url).origin
  check(cooldown(origin)<=Date.now())
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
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
    if(!response.ok){
      await response.body?.cancel()
      throw new Error('行情源未响应')
    }
    const text=await readBody(response,encoding)
    const payload=encoding==='utf-8'?JSON.parse(text):text
    failures.delete(origin)
    return payload
  } catch(error) {
    // Quiet a broken browser route without penalizing a single missing ticker.
    // Keep a longer upstream Retry-After and never blacklist a server region.
    if(typeof window!=='undefined' && !hosted){
      const count=(failures.get(origin)||0)+1
      failures.set(origin,count)
      if(count>=2) pausedUntil.set(origin,Math.max(cooldown(origin),Date.now()+30000))
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

function verifiedQuote(id,qt) {
  check(Array.isArray(qt) && qt[2] === id.slice(2))
  check(qt[0] === exchangeCodes[id.slice(0,2)])
  const stamp = qt[30]
  check(typeof stamp === 'string' && /^\d{8}(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(stamp))
  const time = stamp.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3 $4:$5:$6')
  return {id,name:qt[1],previous:decimal(qt[4]),stamp:time,price:decimal(qt[3])}
}

async function tencent(id) {
  const result = await get('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param='+id+',day,,,'+history+',qfq')
  const item = result.data?.[id]
  check(result.code===0 && item)
  // Tencent returns "day" instead of "qfqday" for indices and periods with no adjustment.
  const rows = item.qfqday ?? item.day
  return {...verifiedQuote(id,item.qt?.[id]),source:'腾讯财经',rows}
}

async function eastmoney(id) {
  const market = id.startsWith('sh') ? 1 : 0
  const url = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid='+market+'.'+id.slice(2)
    +'&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61'
    +'&klt=101&fqt=1&end=20500101&lmt='+history
  const {rc,data} = await get(url)
  check(rc === 0 && data?.market === market && data.code === id.slice(2) && Array.isArray(data.klines))
  const rows = data.klines.map(line=>line.split(','))
  const last = rows.at(-1)
  const previous = decimal(last[2]) - decimal(last[9])
  return {id,source:'东方财富',name:data.name,rows,previous}
}

// Read a data assignment only. Never execute a remote script.
export function adjustSina(id,daily,text){
  const assignment=/^\s*var ([a-z]{2}\d{6})qfq\s*=\s*(\{[^\r\n]+\})\s*;?\s*(?:\/\*[\s\S]*\*\/)?\s*$/.exec(text)
  check(assignment?.[1]===id&&Array.isArray(daily)&&daily.length>=2&&daily.length<=history)
  const {total,data}=JSON.parse(assignment[2])
  check(Array.isArray(data)&&data.length===total&&total>0&&total<500)
  const factors=data.map(({d,f},i)=>{
    check(typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&(!i||d<data[i-1].d))
    check(new Date(d).toISOString().slice(0,10)===d)
    const factor=decimal(f)
    check(factor>0)
    return {date:d,factor}
  })
  check(factors.at(-1).date==='1900-01-01'&&factors[0].date<=daily.at(-1).day&&factors[0].factor===1)
  // Each divisor is effective from its own date, inclusive.
  let index=factors.length-1
  return daily.map(({day,open,close,high,low,volume})=>{
    while(index>0&&day>=factors[index-1].date)index--
    const prices=[open,close,high,low].map(x=>(decimal(x)/factors[index].factor).toFixed(8))
    return [day,...prices,volume]
  })
}

// The batch collector already has a separate dated closing quote for identity checks.
export async function adjustedBars(s,provider,date){
  const {id}=s
  check(isStock(id))
  if(provider==='tencent')return readSeries(id,await tencent(id))
  if(provider==='eastmoney')return readSeries(id,await eastmoney(id))
  check(provider==='sina'&&s.price>0)
  const [daily,adjustments]=await Promise.all([
    get('https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol='+id+'&scale=240&ma=no&datalen='+history,{timeout:4900}),
    get('https://finance.sina.com.cn/realstock/company/'+id+'/qfq.js',{encoding:'gb18030',timeout:4900})
  ])
  const rows=adjustSina(id,daily,adjustments)
  const last=rows.at(-1)
  check(last[0]===date&&[s.open,s.price,s.high,s.low].every((x,i)=>Math.abs(Number(last[i+1])-x)<.0051))
  // A stale adjustment file may agree with today's OHLC while missing an ex-date.
  check(Math.abs(Number(rows.at(-2)[2])-s.previous)<=.0101)
  check(Math.abs(decimal(last[5])/100-s.lots)<=Math.max(1,s.lots*.001))
  return readSeries(id,{id,source:ratioSource,name:s.name,rows,previous:s.previous})
}

// Last-resort unadjusted bars for individual charts and the CSI calendar. A quote from the
// same session supplies the exchange, ticker, name and ex-rights reference.
async function unadjusted(id) {
  const [daily,quote]=await Promise.all([
    get('https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol='+id+'&scale=240&ma=no&datalen='+history),
    get('https://qt.gtimg.cn/q='+id,{encoding:'gb18030'})
  ])
  check(Array.isArray(daily) && daily.length<=history)
  const match=/^v_([a-z]{2}\d{6})="([^"\r\n]+)";$/.exec(quote.trim())
  check(match?.[1]===id)
  const qt=match[2].split('~')
  const rows=daily.map(item=>[item.day,item.open,item.close,item.high,item.low,item.volume])
  return {...verifiedQuote(id,qt),source:rawSource,rows,open:decimal(qt[5])}
}

function relay(id) {
  const origin=window.location.hostname==='chnoorlee.github.io'
    ? 'https://finagent-desk.vercel.app' : window.location.origin
  return get(origin+'/api/bars?id='+id,{hosted:true,timeout:14500})
}

async function fetchSeries(id, preferBackup, browser) {
  const feeds=preferBackup ? [eastmoney,tencent] : [tencent,eastmoney]
  // The hosted route avoids repeated cross-origin failures and shares its edge cache.
  if(browser)feeds.unshift(relay)
  else if(canUseRaw(id))feeds.push(unadjusted)
  for(const feed of feeds) {
    try {
      const record=await feed(id)
      const bars=readSeries(id,record)
      // A cached partial session must never mature into a close on the client.
      if(feed===relay)check(bars.partial===record.partial)
      return {record,bars}
    } catch {
      // Each route must supply a complete, independently verified series.
    }
  }
  throw new Error('无法取得有效日线')
}

function requestSeries(id,preferBackup,browser) {
  if(!isSupportedTicker(id))throw new Error('不支持的证券代码')
  const key=browser?'browser:'+id:id
  if(!pending.has(key)) {
    pending.set(key,fetchSeries(id,preferBackup,browser).finally(()=>pending.delete(key)))
  }
  return pending.get(key)
}

// The server can only use upstream providers. Forward the verified six columns
// and original quote fields needed to re-run the same checks in the browser.
export async function barsForCache(id) {
  const {record,bars}=await requestSeries(id,false,false)
  return {...record,name:bars.name,rows:record.rows.map(row=>row.slice(0,6)),partial:bars.partial,adjusted:bars.adjusted}
}

export async function loadBars(id, preferBackup=false) {
  return (await requestSeries(id,preferBackup,typeof window!=='undefined')).bars
}

// The CSI 300 index has no individual stock splits or dividend adjustments.
export async function benchmarkBars(date) {
  const id='sh000300'
  const bars=await loadBars(id).catch(()=>null)
  if(bars && !bars.partial && bars.dates.at(-1)===date && bars.close.length>=440)return bars
  return readSeries(id,await unadjusted(id))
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

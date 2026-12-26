// Snapshot rows are tuples to keep the entire board small. A three-field row has
// no usable observation. Five fields mean a dated, zero-turnover observation.
export const stockCode=/^(?!000000)(?:(?:00|30|60)\d{4}|(?:688|920)\d{3})$/
export function ticker(code) {
  return (code[0]==='6'?'sh':code[0]==='9'?'bj':'sz')+code
}
export const markets={sh:'沪市',sz:'深市',bj:'北交所'}
export const sources={T:'腾讯财经',S:'新浪财经'}
export const normalize=s=>s.normalize('NFKC').replace(/\s/g,'')
export function validIdentity([code,name,letters]) {
  return typeof code==='string' && stockCode.test(code)
    && typeof name==='string' && /^[\p{Script=Han}A-Za-z0-9*][\p{Script=Han}A-Za-z0-9*.-]{0,23}$/u.test(name)
    && typeof letters==='string' && /^[a-z0-9*.-]{0,32}$/.test(letters)
}
export function validPrices(prices) {
  if(prices.length!==7 || !prices.every(v=>Number.isFinite(v)&&v>0))return false
  const [last,previous,open,high,low,lots,yuan]=prices
  return low<=Math.min(last,open) && high>=Math.max(last,open)
    && high<1e7 && previous<1e7 && lots<1e11 && yuan<1e15
    // Require compatible turnover and lot units (allow one rounded lot).
    && yuan>=low*Math.max(lots-1,0)*100-1 && yuan<=high*(lots+1)*100+1
}
// Carry the original directory session through consecutive provider outages.
export function recentDirectory(asOf,date) {
  if(typeof asOf!=='string'||!/^20\d\d-\d\d-\d\d$/.test(asOf))return false
  const day=new Date(asOf)
  return !!(day.getUTCDay()%6)&&day.toISOString().slice(0,10)===asOf&&asOf<=date&&Date.parse(date)-day.getTime()<=7*86400000
}
export function validSnapshot(pack,now=Date.now()) {
  if(pack?.version!==1 || !Array.isArray(pack.rows) || pack.rows.length<5000 || pack.rows.length>12000
    || !['cninfo','previous'].includes(pack.directory) || typeof pack.date!=='string' || !/^20\d\d-\d\d-\d\d$/.test(pack.date))return false
  const day=new Date(pack.date)
  if(!(day.getUTCDay()%6) || day.toISOString().slice(0,10)!==pack.date)return false
  if(pack.directory==='previous'&&!recentDirectory(pack.directoryDate,pack.date))return false
  const limit=new Date(now+8*3600000+300000).toISOString()
  if(pack.date>limit.slice(0,10))return false
  let prev='',verified=0
  const counts={sh:0,sz:0,bj:0}
  for(const row of pack.rows) {
    if(!Array.isArray(row) || !validIdentity(row) || row[0]<=prev)return false
    prev=row[0]
    if(row.length===3)continue
    const [, , ,time,source]=row
    if(typeof time!=='string'||!/^(?:09|1[0-9]):[0-5]\d:[0-5]\d$/.test(time)
      || time<'09:25:00' || pack.date+'T'+time>limit || !['T','S'].includes(source))return false
    if(row.length===5)continue
    if(!validPrices(row.slice(5)))return false
    verified++
    counts[ticker(prev).slice(0,2)]++
  }
  return verified>=pack.rows.length*.98 && counts.sh>1900 && counts.sz>2300 && counts.bj>200
}
export function quoteBoard(pack) {
  if(!validSnapshot(pack))throw Error('全市场快照校验未通过')
  const rows=pack.rows.map(([symbol,name,letters,time,source,price,previous,open,high,low,lots,amount])=>{
    const id=ticker(symbol),exchange=id.slice(0,2)
    const board=symbol.startsWith('688')?'科创板':symbol.startsWith('30')?'创业板':exchange==='bj'?'北交所':markets[exchange]+'主板'
    const change=price==null?null:(price-previous)/previous
    return {symbol,id,name,letters,time,source:sources[source],exchange,board,price,previous,open,high,low,lots,amount,change,
      match:[symbol,id,name,letters].join(' ').toLowerCase()}
  })
  const traded=rows.filter(s=>s.price!=null)
  const times=traded.map(s=>s.time).sort()
  const up=traded.filter(s=>s.change>0).length,down=traded.filter(s=>s.change<0).length
  return {date:pack.date,directory:pack.directory,directoryDate:pack.directory==='previous'?pack.directoryDate:pack.date,
    rows,up,down,flat:traded.length-up-down,quoted:traded.length,
    total:rows.length,amount:traded.reduce((n,s)=>n+s.amount,0),from:times[0],to:times.at(-1),
    providers:[...new Set(traded.map(s=>s.source))].join(' / '),byCode:new Map(rows.map(s=>[s.symbol,s]))}
}
export function comparePacks(a,b) {
  if(!b)return 1
  if(a.date!==b.date)return a.date>b.date?1:-1
  // A single lagging batch must never turn a verified close back into a partial session.
  const closed=p=>p.rows.every(r=>r.length!==12||r[3]>='15:00:00')
  const priority=Number(closed(a))-Number(closed(b))
  if(priority)return priority
  // Use the median per-stock time, so a single late tick cannot mask a partial refresh.
  const median=p=>{
    const times=p.rows.filter(r=>r.length===12).map(r=>r[3]).sort()
    return times[Math.floor(times.length/2)]
  }
  return median(a).localeCompare(median(b)) ||
    a.rows.filter(r=>r.length===12).length-b.rows.filter(r=>r.length===12).length ||
    a.rows.filter(r=>r.length>3).length-b.rows.filter(r=>r.length>3).length
}

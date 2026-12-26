// Only the compact, verified cross-section and NAVs leave this runner.
// Intraday data and unadjusted bars are excluded, never silently substituted.
import {readFile,writeFile} from 'node:fs/promises'
import {setTimeout as pause} from 'node:timers/promises'
import {benchmarkBars,adjustedBars} from '../site/market.js'
import {quoteBoard} from '../site/quotes.js'
import {trainMarket} from './alpha.mjs'
import {decodeStudy} from '../site/study.js'

const [file,out,previousDate]=process.argv.slice(2)
const book=quoteBoard(JSON.parse(await readFile(file,'utf8')))
const {date}=book
const probe=process.env.PREFLIGHT_ONLY==='true'
if(!probe && previousDate && date<=previousDate){
  console.log('Already trained through',previousDate)
  process.exit(0)
}
if(book.from<'15:00:00' || Date.now()-Date.parse(date)>7*86400000)throw Error('Need a recent full close')
let benchmark
for(const delay of [0,8000,24000]){
  if(delay)await pause(delay)
  const b=await benchmarkBars(date).catch(()=>null)
  if(b&&!b.partial&&b.dates.at(-1)===date&&b.close.length>=440){
    benchmark=b
    break
  }
}
if(!benchmark)throw Error('CSI 300 calendar unavailable or misaligned')
console.log('CSI 300 calendar',date,benchmark.source,benchmark.close.length)
const listed=book.rows.filter(s=>s.time)
const pool=listed.slice().sort((a,b)=>(Number(a.symbol)%1000-Number(b.symbol)%1000)||a.id.localeCompare(b.id))
const series=new Map()
const failed=new Set()
const sources={}
const tradingDays=new Map(benchmark.dates.map(d=>[d,d]))
// Defer unhealthy feeds rather than repeating a failing request for every symbol.
const health=new Map()
async function retrieve(s,priority){
  const providers=priority==='tencent'?['tencent','sina','eastmoney']:['sina','eastmoney','tencent']
  for(const provider of providers){
    if(provider==='sina'&&!s.price)continue
    const status=health.get(provider)||{errors:0,until:0}
    health.set(provider,status)
    if(status.until>Date.now())continue
    try{
      const r=await adjustedBars(s,provider,date)
      if(r.adjusted===false||r.partial||r.dates.at(-1)>date)continue
      if(s.price && (r.dates.at(-1)!==date||Math.abs(r.close.at(-1)-s.price)>.0051))continue
      if(s.price&&Math.abs(r.close.at(-2)-s.previous)>.0101)continue
      if(!s.price&&r.dates.at(-1)===date&&r.volume.at(-1)>0)continue
      const {id,dates,close,volume,source}=r
      series.set(id,{id,dates:dates.map(d=>tradingDays.get(d)??d),close,volume,source})
      sources[source]=(sources[source]||0)+1
      status.errors=0
      return true
    }catch{
      if(++status.errors>=15){
        status.until=Date.now()+60000
        status.errors=0
        console.warn('Pausing unavailable provider for 60s',provider)
      }
    }
  }
  return false
}
async function batch(group,retry=false){
  let next=0,start=Date.now(),done=0
  async function worker(){
    while(next<group.length){
      const i=next++,s=group[i]
      const delay=Math.max(0,start-Date.now())
      start=Math.max(start,Date.now())+(retry?300:94)
      if(delay)await pause(delay)
      const alternate=s.exchange!=='bj'&&i%3===(retry?1:0)?'tencent':'sina'
      if(!await retrieve(s,alternate))failed.add(s.id)
      else failed.delete(s.id)
      if(++done%250===0)console.log(date,done,'of',group.length,'verified series',series.size,'total',sources)
    }
  }
  await Promise.all(Array.from({length:retry?3:8},worker))
}
await batch(pool.slice(0,80))
console.log('Preflight',series.size,'of 80',sources)
if(series.size<60||(sources['新浪财经（复权因子）']||0)+(sources['东方财富']||0)<25)throw Error('Preflight failed, refusing a partial universe')
if(probe)process.exit(0)
await batch(pool.slice(80))
if(failed.size>0&&failed.size<listed.length*.2){
  await pause(2000)
  await batch(listed.filter(s=>failed.has(s.id)),true)
}
console.log('History',date,series.size,'of',listed.length,sources)
if(series.size<listed.length*.9)throw Error('Insufficient historical coverage')
const calendar=benchmark.dates
const {scores,model,backtest}=trainMarket({
  calendar,benchmark:benchmark.close,stocks:listed.map(s=>series.get(s.id)).filter(Boolean)
})
const points=new Map(scores.map(s=>[s.id,s]))
const round=n=>Number(n.toFixed(9))
const rows=listed.map(s=>{
  const r=series.get(s.id),a=points.get(s.id)
  const identity=[s.symbol,s.name,s.letters]
  if(!s.price||!r||!a){
    const reason=!s.price?'无成交':!r?'复权行情未通过校验':r.dates.length<61?'历史不足 61 日':'近 61 个交易日存在缺口'
    return [...identity,reason]
  }
  return [...identity,r.source,s.price,round(s.change),round(a.score),round(a.m20),round(a.m60),
    round(a.vol),round(a.dd),round(a.vr),...a.contributions.map(round)]
})
const pack={version:1,date,directoryDate:book.directoryDate,calendar,model,backtest,rows,sources}
const study=decodeStudy(pack)
console.log('Validated',date,study.scores.length,'scored',study.missing.length,'excluded',study.backtest.universe,'backtested',model.samples,'training labels')
console.log('Eligible',Object.fromEntries(['sh','sz','bj'].map(m=>[m,study.scores.filter(s=>s.id.startsWith(m)).length])))
console.log('Exclusions',Object.fromEntries([...new Set(study.missing.map(s=>s.reason))].map(r=>[r,study.missing.filter(s=>s.reason===r).length])))
const payload=JSON.stringify(pack)+'\n'
if(Buffer.byteLength(payload)>2500000)throw Error('Oversized study')
await writeFile(out,payload,{flag:'wx'})

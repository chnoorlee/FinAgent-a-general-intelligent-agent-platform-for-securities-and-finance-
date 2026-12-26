import bundled from '../site/quotes.json' with {type:'json'}
import {validSnapshot,comparePacks} from '../site/quotes.js'
import {collect} from '../scripts/quote_feed.mjs'

const archive='https://raw.githubusercontent.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/finagent-market/site/quotes.json'

async function closingPack() {
  const response=await fetch(archive,{signal:AbortSignal.timeout(3800),redirect:'error',credentials:'omit'})
  if(!response.ok) {
    await response.body?.cancel()
    return null
  }
  const chunks=[]
  let size=0
  for await(const chunk of response.body) {
    size+=chunk.byteLength
    if(size>1500000)return null
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

// This decides whether to poll. The trading session always comes from quotes.
export function shouldPoll(pack,now=Date.now()) {
  if(!pack)return true
  const local=new Date(now+8*3600000)
  const iso=local.toISOString(),date=iso.slice(0,10),time=iso.slice(11,16)
  if(local.getUTCDay()%6 && time>='09:30' && time<'17:00') {
    if(pack.date<date || time<'15:10')return true
    return pack.rows.some(r=>r.length===12 && r[3]<'15:00:00')
  }
  if((pack.date<date || time>='15:00') && pack.rows.some(r=>r.length===12 && r[3]<'15:00:00'))return true
  const day=Date.parse(pack.date)
  for(let d=day+86400000;d<=Date.parse(date);d+=86400000) {
    if(new Date(d).getUTCDay()%6 && (d<Date.parse(date)||time>='15:10'))return true
  }
  return false
}

let latest,inFlight
async function refresh() {
  let pack=latest || (validSnapshot(bundled)?bundled:null)
  let source=latest?'cached':'bundled'
  const saved=await closingPack().catch(()=>null)
  if(validSnapshot(saved) && comparePacks(saved,pack)>=0) {
    pack=saved
    source='published'
  }
  if(shouldPoll(pack)) {
    const current=await collect(pack,{timeout:20000}).catch(()=>null)
    if(current && comparePacks(current,pack)>0) {
      pack=current
      source='providers'
    } else source=current?'unchanged':'fallback'
  }
  if(!pack)return null
  latest=pack
  return {pack,source}
}

export default async function handler(req,res) {
  res.setHeader('Content-Type','application/json; charset=utf-8')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Access-Control-Allow-Origin','https://chnoorlee.github.io')
  res.setHeader('Access-Control-Expose-Headers','X-FinAgent-Source, X-FinAgent-Date')
  function reject(status,error) {
    res.statusCode=status
    res.setHeader('Cache-Control','no-store')
    return res.end(req.method==='HEAD'?undefined:JSON.stringify({error}))
  }
  if(!['GET','HEAD'].includes(req.method)) {
    res.setHeader('Allow','GET, HEAD')
    return reject(405,'Method not allowed')
  }
  if(req.url.includes('?')||Object.keys(req.query||{}).length)return reject(400,'Unexpected parameter')
  inFlight??=refresh().finally(()=>{inFlight=null})
  const result=await inFlight
  if(!result)return reject(503,'Verified quotes unavailable')
  const {pack,source}=result
  res.statusCode=200
  res.setHeader('X-FinAgent-Date',pack.date)
  res.setHeader('X-FinAgent-Source',source)
  res.setHeader('Cache-Control','public, max-age=0, must-revalidate')
  res.setHeader('Vercel-CDN-Cache-Control','public, s-maxage=120, stale-while-revalidate=60')
  return res.end(req.method==='HEAD'?undefined:JSON.stringify(pack))
}

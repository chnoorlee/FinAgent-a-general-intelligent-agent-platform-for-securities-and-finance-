import {latestRelease} from '../scripts/publications.mjs'

let latest,inFlight
async function refresh(){
  const current=await latestRelease('study')
  if(current&&(!latest||current.date>=latest.date)){
    latest=current
    return {pack:latest,source:'published'}
  }
  return latest?{pack:latest,source:'cached'}:null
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
  if(!result)return reject(503,'Verified study unavailable')
  const {pack,source}=result
  res.statusCode=200
  res.setHeader('X-FinAgent-Date',pack.date)
  res.setHeader('X-FinAgent-Source',source)
  res.setHeader('Cache-Control','public, max-age=0, must-revalidate')
  res.setHeader('Vercel-CDN-Cache-Control','public, s-maxage=300, stale-while-revalidate=60')
  return res.end(req.method==='HEAD'?undefined:JSON.stringify(pack))
}

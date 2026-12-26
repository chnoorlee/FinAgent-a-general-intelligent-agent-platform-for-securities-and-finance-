import {barsForCache,isSupportedTicker} from '../site/market.js'

export default async function handler(req,res) {
  res.setHeader('Content-Type','application/json; charset=utf-8')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Access-Control-Allow-Origin','https://chnoorlee.github.io')
  function reject(status,error) {
    res.statusCode=status
    res.setHeader('Cache-Control','no-store')
    return res.end(req.method==='HEAD'?undefined:JSON.stringify({error}))
  }
  if(req.method!=='GET' && req.method!=='HEAD') {
    res.setHeader('Allow','GET, HEAD')
    return reject(405,'Method not allowed')
  }
  // Accept one canonical ticker only. Never forward a client URL or headers.
  const id=/^[^?]*\?id=([a-z]{2}\d{6})$/.exec(req.url)?.[1]
  if(!isSupportedTicker(id))return reject(400,'Unsupported ticker')

  let quote
  try {
    quote=await barsForCache(id)
  } catch {
    return reject(503,'Daily bars unavailable')
  }
  res.statusCode=200
  res.setHeader('X-FinAgent-Date',quote.rows.at(-1)[0])
  res.setHeader('Cache-Control','public, max-age=0, must-revalidate')
  res.setHeader('Vercel-CDN-Cache-Control',quote.partial
    ? 'public, s-maxage=30'
    : 'public, s-maxage=120, stale-while-revalidate=30')
  return res.end(req.method==='HEAD'?undefined:JSON.stringify(quote))
}

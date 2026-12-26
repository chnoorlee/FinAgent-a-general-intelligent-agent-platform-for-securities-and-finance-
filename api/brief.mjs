import bundled from '../site/brief.json' with {type:'json'}
import {validateBrief} from '../site/brief.js'
import {universe} from '../site/market.js'

const reportUrl='https://raw.githubusercontent.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/finagent-reports/site/brief.json'
const tickers=new Set(universe.map(s=>s.id))
const maxBytes=64*1024

function verified(brief) {
  return validateBrief(brief) && Date.parse(brief.generatedAt)<=Date.now()+300_000
    && Object.keys(brief.stocks).every(id=>tickers.has(id))
}

async function published() {
  try {
    const response=await fetch(reportUrl,{
      redirect:'error',credentials:'omit',signal:AbortSignal.timeout(3500)
    })
    if(response.status!==200) {
      await response.body?.cancel()
      return null
    }
    // Limit the decoded payload too, even if Content-Length is absent or compressed.
    const chunks=[]
    let length=0
    for await(const chunk of response.body) {
      length+=chunk.byteLength
      if(length>maxBytes)return null
      chunks.push(chunk)
    }
    const brief=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return verified(brief)?brief:null
  } catch {
    // Remote publication is optional. The source header identifies the fallback.
    return null
  }
}

export default async function handler(req,res) {
  res.setHeader('Content-Type','application/json; charset=utf-8')
  res.setHeader('X-Content-Type-Options','nosniff')
  function reject(status,error) {
    res.statusCode=status
    res.setHeader('Cache-Control','no-store')
    return res.end(req.method==='HEAD'?undefined:JSON.stringify({error}))
  }
  if(req.method!=='GET' && req.method!=='HEAD') {
    res.setHeader('Allow','GET, HEAD')
    return reject(405,'Method not allowed')
  }
  if(req.url?.includes('?') || Object.keys(req.query??{}).length) {
    return reject(400,'Query parameters are not supported')
  }

  const local=verified(bundled)?bundled:null
  const remote=await published()
  const latest=remote && (!local || remote.date>local.date ||
    (remote.date===local.date && remote.generatedAt>=local.generatedAt))
  const brief=latest?remote:local
  if(!brief)return reject(503,'No verified report available')

  res.statusCode=200
  res.setHeader('X-FinAgent-Date',brief.date)
  res.setHeader('X-FinAgent-Source',latest?'github':'bundled')
  res.setHeader('Cache-Control','public, max-age=0, must-revalidate')
  res.setHeader('Vercel-CDN-Cache-Control','public, s-maxage=300, stale-while-revalidate=60')
  return res.end(req.method==='HEAD'?undefined:JSON.stringify(brief))
}

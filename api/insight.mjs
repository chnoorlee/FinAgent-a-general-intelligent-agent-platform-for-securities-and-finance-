import {isIP} from 'node:net'
import {latestRelease} from '../scripts/publications.mjs'
import {quoteBoard,stockCode} from '../site/quotes.js'
import {decodeStudy} from '../site/study.js'
import {interpret,makeFacts,modelEvidence} from '../scripts/interpret.mjs'
import {stockContext} from '../scripts/stock_context.mjs'
import {coverage} from '../site/evidence.js'
import {analyze} from '../scripts/insight_store.mjs'

const sites=new Set(['https://finagent-desk.vercel.app','https://chnoorlee.github.io'])
let recent,loading
async function verifiedClose(){
  if(recent&&Date.now()-recent.at<120000)return recent
  loading??=Promise.all([latestRelease('quotes'),latestRelease('study')]).then(([raw,study])=>{
    if(!raw||study?.date>raw.date||raw.date<recent?.book.date)throw Error('Missing latest verified close')
    const book=quoteBoard(raw)
    if(book.from<'15:00:00')throw Error('Market still open')
    const scores=study?.date===book.date?decodeStudy(study).byCode:null
    recent={book,scores,at:Date.now()}
    return recent
  }).finally(()=>{loading=null})
  return loading
}

function input(req){
  let body=req.body
  if(Buffer.isBuffer(body))body=body.toString('utf8')
  if(typeof body==='string')body=JSON.parse(body)
  if(!body||Object.getPrototypeOf(body)!==Object.prototype||Object.keys(body).sort().join()!=='date,symbol'||
    typeof body.symbol!=='string'||!stockCode.test(body.symbol)||
    typeof body.date!=='string'||!/^20\d\d-\d\d-\d\d$/.test(body.date))return null
  return body
}

export function createHandler({snapshot=verifiedClose,context=stockContext,store,clock=Date.now,generate=interpret,env=process.env}={}){
  return async function handler(req,res){
    const headers=req.headers
    res.setHeader('Vary','Origin')
    res.setHeader('Cache-Control','private, no-store')
    res.setHeader('Content-Type','application/json; charset=utf-8')
    res.setHeader('X-Content-Type-Options','nosniff')
    function send(status,data){
      res.statusCode=status
      return res.end(status===204?undefined:JSON.stringify(data??{error:'Insight unavailable'}))
    }
    if(!sites.has(headers.origin))return send(403)
    res.setHeader('Access-Control-Allow-Origin',headers.origin)
    res.setHeader('Access-Control-Expose-Headers','Retry-After')
    res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers','Content-Type, X-FinAgent-Check')
    if(req.method==='OPTIONS')return send(204)
    if(req.method!=='POST'){
      res.setHeader('Allow','POST, OPTIONS')
      return send(405)
    }
    if(req.url.includes('?')||Object.keys(req.query||{}).length)return send(400)
    if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type']))return send(415)
    if(Number(headers['content-length'])>256)return send(413)
    let body
    try{body=input(req)}catch{return send(400)}
    if(!body)return send(400)
    const {symbol,date}=body
    const key=env.DEEPSEEK_API_KEY
    if(!key||!env.BLOB_READ_WRITE_TOKEN||env.VERCEL_ENV!=='production')return send(503)
    const ip=(headers['x-vercel-forwarded-for']||headers['x-real-ip']||'').split(',')[0].trim()
    if(!isIP(ip))return send(403)
    try{
      const {book,scores}=await snapshot()
      if(date!==book.date)return send(409)
      const age=clock()-Date.parse(date+'T15:00:00+08:00')
      if(!(age>=0&&age<=10*86400000))return send(409)
      const quote=book.byCode.get(symbol)
      if(!quote||quote.time&&quote.time<'15:00:00')return send(422)
      const facts=makeFacts(quote,scores?.get(symbol))??{traded:-1}
      const scope=facts.traded===-1?'disclosures':!facts.traded?'suspended':facts.percentile==null?'quote':'full'
      const evidence=await context(quote,date,clock(),book.rows)
      const sources={symbol,date,scope,evidence,close:quote.time?{source:quote.source,time:quote.time}:null}
      if(!coverage(evidence))return send(quote.time?503:422,sources)
      // Hash only information used for interpretation. A new fetch timestamp or
      // a different article URL alone must not trigger another paid generation.
      const dailyFacts={close:makeFacts(quote),context:modelEvidence(evidence,date)}
      const result=await analyze({symbol,date,scope,key,ip,store,clock,dailyFacts,
        checkOnly:headers['x-finagent-check']==='1',
        generate:()=>generate(facts,key,fetch,evidence,date)})
      if(result.retry)res.setHeader('Retry-After',String(result.retry))
      if(result.status!==200)return send(result.status,[429,502,503].includes(result.status)?
        {...sources,...(result.degraded?{degraded:true}:{})}:undefined)
      const {item,cached}=result
      return send(200,{...sources,cached,scope:item.scope,model:'deepseek-flash',
        generatedAt:new Date(item.at).toISOString(),note:item.note})
    }catch(error){
      // Bounded operational labels only. Never expose provider messages or headers.
      if(['conflict','throttled','timeout','write'].includes(error?.kind)){
        res.setHeader('X-FinAgent-Retry',error.kind)
        res.setHeader('Retry-After','15')
      }
      return send(503)
    }
  }
}

export default createHandler()

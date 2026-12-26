import {createHash,createHmac,randomUUID} from 'node:crypto'
import {setTimeout as pause} from 'node:timers/promises'
import {stockCode} from '../site/quotes.js'
import {validNote} from './interpret.mjs'
import {evidenceTTL} from '../site/evidence.js'

// One private, size-bounded document. All instances reserve against the same
// ETag before contacting DeepSeek. Never fallback to instance-local quotas.
const path='insights-v1.json'
export const blobStore={
  async read(){
    const {get}=await import('@vercel/blob')
    // Conditional updates need the origin object's strong ETag. A compressed
    // HTTP representation may carry a different or weak validator.
    const response=await get(path,{access:'private',useCache:false,
      headers:{'Accept-Encoding':'identity'},abortSignal:AbortSignal.timeout(3500)})
    if(response===null)return null
    if(response.statusCode!==200||!response.blob.etag||response.blob.size>600000)throw Error('Invalid private cache')
    return {etag:response.blob.etag,state:await new Response(response.stream).json()}
  },
  async write(state,etag){
    const {put}=await import('@vercel/blob')
    await put(path,JSON.stringify(state),{
      access:'private',addRandomSuffix:false,contentType:'application/json',ttlDays:10,
      ...(etag?{ifMatch:etag}:{allowOverwrite:false}),abortSignal:AbortSignal.timeout(3500)
    })
  }
}

const daily=240,capacity=256,perClient=60,burst=6
const dayOf=now=>new Date(now+8*3600000).toISOString().slice(0,10)
const record=x=>x!==null&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype
const validDay=x=>typeof x==='string'&&/^20\d\d-\d\d-\d\d$/.test(x)&&new Date(x).toISOString().slice(0,10)===x
function validEntry([symbol,e]){
  return stockCode.test(symbol)&&Number.isSafeInteger(e?.at)&&typeof e.token==='string'&&typeof e.revision==='string'
    &&['quote','full','suspended','disclosures'].includes(e.scope)
    &&(e.status==='ready'?validNote(e.note):['pending','failed'].includes(e.status))
}
function validState(s){
  if(s?.version!==1||!validDay(s.day)||!validDay(s.session)||s.session>s.day||
    !Number.isInteger(s.used)||s.used<0||s.used>daily||!record(s.clients)||!record(s.entries))return false
  const entries=Object.entries(s.entries),counts=Object.values(s.clients)
  return entries.length<=capacity&&entries.every(validEntry)&&counts.length<=daily&&
    counts.every(c=>Number.isSafeInteger(c?.n)&&c.n>0&&c.n<=perClient&&Array.isArray(c.recent)&&
      c.recent.length<=burst&&c.recent.every(Number.isSafeInteger))&&counts.reduce((sum,c)=>sum+c.n,0)===s.used
}

// Re-read and re-evaluate a failed conditional write. Only storage operations
// may retry. The model call is outside the transaction and is never repeated.
async function transact(store,date,clock,change){
  const until=Date.now()+8500
  for(let attempt=0;attempt<4;attempt++){
    const current=await store.read()
    const now=clock(),day=dayOf(now)
    if(current!==null&&(!current.etag||!validState(current.state)))throw Error('Cache verification failed')
    const state=current?.state??{version:1,day,session:date,used:0,clients:{},entries:{}}
    if(state.session>date)return {status:409}
    if(state.day>day)throw Error('Clock conflict')
    if(state.day!==day)Object.assign(state,{day,used:0,clients:{}})
    if(state.session!==date)Object.assign(state,{session:date,entries:{}})
    const result=change(state,now)
    if(!result.write)return result
    try{
      await store.write(state,current?.etag)
      return result
    }catch(error){
      if(attempt===3||Date.now()>until){
        const kind=/precondition|etag mismatch/i.test(error?.message)?'conflict':
          /rate limit|too many requests/i.test(error?.message)?'throttled':
          /timeout|aborted/i.test(error?.message)?'timeout':'write'
        throw Object.assign(Error('Private cache unavailable'),{kind})
      }
      await pause(150*2**attempt+Math.floor(Math.random()*180))
    }
  }
}

function reserve(s,now,{symbol,scope,ip,key,token,revision,checkOnly,sources}){
  const previous=s.entries[symbol]
  if(previous){
    if(previous.status==='ready'&&previous.revision===revision)return {status:200,item:previous,cached:true}
    // Providers can briefly disappear on another instance. Do not overwrite
    // a more complete note or charge again until the sources can be rechecked.
    if(previous.status==='ready'&&(previous.sources&~sources)&&now-previous.at<2*evidenceTTL)
      return {status:503,degraded:true,retry:Math.ceil((2*evidenceTTL-now+previous.at)/1000)}
    if(previous.status==='pending'&&now-previous.at<75000)return {status:202,retry:4}
    if(previous.status==='failed'&&now-previous.at<60000)return {status:502,retry:60}
  }
  // A status poll can never reserve another generation, even across instances
  // that see different news headlines or a temporarily incomplete source.
  if(checkOnly)return {status:503}
  // The daily pseudonym is only used to count new attempts. Raw IPs are not stored.
  const client=createHmac('sha256',key).update('quota/'+s.day+'/'+ip).digest('hex')
  const counter=s.clients[client]??{n:0,recent:[]}
  const recent=counter.recent.filter(at=>now-at<60000)
  if(s.used>=daily||counter.n>=perClient){
    return {status:429,retry:Math.ceil((Date.parse(s.day+'T00:00:00+08:00')+86400000-now)/1000)}
  }
  if(recent.length>=burst)return {status:429,retry:Math.max(1,60-Math.floor((now-recent[0])/1000))}
  if(!previous&&Object.keys(s.entries).length>=capacity){
    const oldest=Object.keys(s.entries).filter(k=>s.entries[k].status!=='pending'||now-s.entries[k].at>=75000)
      .sort((a,b)=>s.entries[a].at-s.entries[b].at)[0]
    if(!oldest)return {status:503}
    delete s.entries[oldest]
  }
  s.used++
  s.clients[client]={n:counter.n+1,recent:[...recent,now]}
  s.entries[symbol]={status:'pending',at:now,token,scope,revision,sources}
  return {write:true,status:201}
}

export async function analyze({symbol,date,scope,ip,key,generate,dailyFacts,checkOnly=false,store=blobStore,clock=Date.now}){
  const token=randomUUID()
  // The arrival of optional history alone must not bill an existing quote-only note again.
  const revision=createHash('sha256').update(JSON.stringify(dailyFacts??{})).digest('hex')
  const c=dailyFacts?.context
  const sources=c?[c.news.length,c.announcements.length,c.financials,c.flow]
    .reduce((mask,present,i)=>present?mask|(1<<i):mask,0):0
  const reservation=await transact(store,date,clock,(s,t)=>reserve(s,t,{symbol,scope,ip,key,token,revision,checkOnly,sources}))
  if(reservation.status!==201)return reservation
  let note
  try{note=await generate()}catch{ /* Keep the reservation charged and record a cooldown. */ }
  return transact(store,date,clock,(s,now)=>{
    const current=s.entries[symbol]
    if(current?.token!==token)return {status:409}
    if(current.status==='ready')return {status:200,item:current,cached:false}
    if(!validNote(note)){
      s.entries[symbol]={...current,status:'failed',at:now}
      return {write:true,status:502,retry:60}
    }
    const item={...current,status:'ready',at:now,note}
    s.entries[symbol]=item
    return {write:true,status:200,item,cached:false}
  })
}

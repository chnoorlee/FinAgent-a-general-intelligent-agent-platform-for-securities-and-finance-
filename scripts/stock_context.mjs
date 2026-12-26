import {getNews,getAnnouncements} from './stock_events.mjs'
import {getFinancials,getFlow} from './stock_fundamentals.mjs'
import {validSource,evidenceTTL} from '../site/evidence.js'
import {stockCode} from '../site/quotes.js'

const adapters={news:getNews,announcements:getAnnouncements,financials:getFinancials,flow:getFlow}
const deadline=6500

export async function collectEvidence(quote,session,now=Date.now(),sources=adapters,directory){
  const {symbol,name,price,amount}=quote
  if(!stockCode.test(symbol))throw Error('Unverified symbol')
  const options={now,session,price,amount,change:quote.change,directory}
  async function read(kind){
    const many=kind==='news'||kind==='announcements'
    if(kind==='flow'&&!(price>0))return null
    let timer
    try{
      const result=await Promise.race([sources[kind](symbol,name,options),
        new Promise(resolve=>{timer=setTimeout(()=>resolve(null),deadline)})])
      const valid=row=>validSource(kind,row,session,now)
      if(many)return Array.isArray(result)?result.filter(valid).slice(0,3):[]
      return valid(result)?result:null
    }catch{return many?[]:null}
    finally{clearTimeout(timer)}
  }
  const [news,announcements,financials,flow]=await Promise.all(Object.keys(adapters).map(read))
  return {checkedAt:now,news,announcements,financials,flow}
}

// Bound per-instance fan-out separately from the shared model quota. Nothing
// from the upstream feeds is persisted in Blob or a local database.
export function contextReader(collect=collectEvidence){
  const active=new Map(),recent=new Map()
  let starts=[]
  return async (quote,session,now,directory)=>{
    const id=[session,quote.symbol,quote.price,quote.amount,quote.change,quote.name].join('/')
    const hit=recent.get(id)
    if(hit&&now-hit.checkedAt<evidenceTTL)return hit
    if(active.has(id))return active.get(id)
    starts=starts.filter(t=>now-t<60000)
    if(active.size>=10||starts.length>=60)throw Object.assign(Error('Busy'),{kind:'throttled'})
    starts.push(now)
    const work=collect(quote,session,now,adapters,directory).then(e=>{
      recent.delete(id)
      recent.set(id,e)
      if(recent.size>64)recent.delete(recent.keys().next().value)
      return e
    }).finally(()=>active.delete(id))
    active.set(id,work)
    return work
  }
}
export const stockContext=contextReader()

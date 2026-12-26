import {comparePacks,validSnapshot} from '../site/quotes.js'
import {decodeStudy} from '../site/study.js'

const base='https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/releases/download/finagent-rolling/'
async function fetchSlot(type,slot) {
  const response=await fetch(base+type+'-'+slot+'.json',{
    signal:AbortSignal.timeout(6200),credentials:'omit',cache:'no-store'
  })
  if(!response.ok){
    await response.body?.cancel()
    return null
  }
  const chunks=[]
  let size=0
  for await(const chunk of response.body) {
    size+=chunk.byteLength
    if(size>2500000)return null
    chunks.push(chunk)
  }
  const pack=JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if(type==='study')decodeStudy(pack)
  else if(!validSnapshot(pack)||pack.rows.some(r=>r.length===12&&r[3]<'15:00:00'))return null
  return pack
}
// The write target is always the opposite of the newest valid slot.
// Decide by session date, never by asset name or by upload timestamp.
export function rotation(type,candidates) {
  if(!['study','quotes'].includes(type))throw Error('Unknown publication')
  const compare=type==='study'?(a,b)=>a.date.localeCompare(b.date):comparePacks
  const last=candidates.slice().sort((a,b)=>compare(b.data,a.data))[0]
  const next=type+(last?.name===type+'-a.json'?'-b.json':'-a.json')
  return {last,next}
}
export async function latestRelease(type){
  if(!['study','quotes'].includes(type))throw Error('Unknown publication')
  const candidates=await Promise.all(['a','b'].map(slot=>fetchSlot(type,slot).catch(()=>null)))
  const available=candidates.flatMap((data,i)=>data?[{name:type+(i?'-b.json':'-a.json'),data}]:[])
  return rotation(type,available).last?.data||null
}

import {validIdentity, validPrices, validSnapshot, ticker, normalize} from '../site/quotes.js'

async function text(url,signal,ms,referer) {
  const response=await fetch(url,{
    signal:AbortSignal.any([signal,AbortSignal.timeout(ms)]),redirect:'error',credentials:'omit',
    headers:referer?{Referer:referer}:{}
  })
  if(!response.ok) {
    await response.body?.cancel()
    throw Error('HTTP '+response.status)
  }
  let length=0
  const chunks=[]
  for await(const chunk of response.body) {
    length+=chunk.byteLength
    if(length>1500000)throw Error('Oversized provider payload')
    chunks.push(chunk)
  }
  return new TextDecoder(referer?'gb18030':'utf-8').decode(Buffer.concat(chunks))
}

export function directory(stockList) {
  // CNINFO lists the current A-share search block, B shares, CDRs, then
  // historical codes (including pre-migration Beijing tickers). Fail on reorder.
  const end=stockList.findIndex(r=>r.category==='B股')
  if(end<5000 || end>12000)throw Error('Unexpected CNINFO directory')
  const rows=stockList.slice(0,end).map(({code,category,zwjc,pinyin},i)=>{
    const row=[code,normalize(zwjc),normalize(pinyin||'').toLowerCase()]
    if(category!=='A股' || !validIdentity(row) || (i&&code<=stockList[i-1].code))throw Error('Invalid CNINFO entry')
    return row
  })
  return rows
}

const number=s=>typeof s==='string'&&/^\d+(?:\.\d+)?$/.test(s)?Number(s):NaN
const venue={sh:'1',sz:'51',bj:'62'}
export function parseBatch(body,source,requested,now=Date.now()) {
  // Never evaluate quote scripts. Accept only the requested exchange + symbol.
  const tx=source==='T'
  const pattern=tx?/^v_([a-z]{2}\d{6})="([^"\r\n]*)";\s*$/gm:/^var hq_str_([a-z]{2}\d{6})="([^"\r\n]*)";\s*$/gm
  const quotes=new Map(),seen=new Set()
  const cutoff=new Date(now+8*3600000+300000).toISOString()
  for(const [,id,values] of body.matchAll(pattern)) {
    if(!requested.has(id))continue
    if(seen.has(id)){quotes.delete(id);continue}
    seen.add(id)
    const f=values.split(tx?'~':',')
    if(tx && (f[0]!==venue[id.slice(0,2)] || f[2]!==id.slice(2)))continue
    const stamp=tx?f[30]?.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/,'$1-$2-$3T$4:$5:$6'):f[30]+'T'+f[31]
    if(!stamp || !/^20\d\d-\d\d-\d\dT(?:09|1\d):[0-5]\d:[0-5]\d$/.test(stamp) || stamp>cutoff)continue
    const [date,time]=stamp.split('T')
    const day=new Date(date)
    if(!(day.getUTCDay()%6) || day.toISOString().slice(0,10)!==date || time<'09:25:00')continue
    // Shanghai STAR volume in Tencent snapshots, and all Sina volumes, are shares.
    const lots=tx?number(f[6])/(id.startsWith('sh688')?100:1):number(f[8])/100
    const amount=number(tx?f[35]?.split('/')[2]:f[9])
    const prices=[...(tx?[3,4,5,33,34]:[3,2,1,4,5]).map(i=>number(f[i])),lots,amount]
    if(validPrices(prices))quotes.set(id,{date,fields:[time,source,...prices]})
    else if(lots===0 && amount===0 && prices[2]===0 && prices[1]>0)quotes.set(id,{date,fields:[time,source]})
  }
  return quotes
}

async function batch(ids,source,signal) {
  const tx=source==='T'
  const host=tx?'https://qt.gtimg.cn/q=':'https://hq.sinajs.cn/list='
  const body=await text(host+ids.join(','),signal,4500,tx?'https://gu.qq.com/':'https://finance.sina.com.cn/')
  return parseBatch(body,source,new Set(ids))
}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
export async function collect(previous,{timeout=25000,cloud=false}={}) {
  const signal=AbortSignal.timeout(timeout)
  let rows,origin='cninfo'
  for(let attempt=0;attempt<(cloud?2:1);attempt++){
    if(attempt)await pause(1500)
    try {
      const body=await text('https://www.cninfo.com.cn/new/data/szse_stock.json',signal,cloud?24000:4500)
      const candidates=directory(JSON.parse(body).stockList)
      if(previous && candidates.length<previous.rows.length*.99)throw Error('Incomplete directory')
      rows=candidates
      break
    } catch(error) {
      if(cloud)console.warn('CNINFO attempt',attempt+1,error.cause?.code||error.name)
      if(signal.aborted||/HTTP (403|429)/.test(error.message))break
    }
  }
  if(!rows){
    if(!previous)throw Error('Missing A-share directory')
    rows=previous.rows.map(r=>r.slice(0,3))
    origin='previous'
  }

  const observations=new Map()
  async function scan(ids,source) {
    let cursor=0,failures=0,stopped=false
    const width=source==='T'?170:100
    async function worker(){
      while(cursor<ids.length&&!stopped&&!signal.aborted&&failures<3) {
        const start=cursor
        cursor+=width
        const group=ids.slice(start,cursor)
        try {
          const found=await batch(group,source,signal)
          failures=found.size?0:failures+1
          for(const [id,row] of found)observations.set(id,row)
        } catch (error) {
          if(/HTTP (429|403)/.test(error.message)){stopped=true;return}
          failures++
        }
        if(cursor<ids.length)await pause(cloud?380:180)
      }
    }
    await Promise.all(Array.from({length:cloud?2:4},worker))
  }
  const keys=rows.map(([code])=>ticker(code))
  await scan(keys,'T')
  const dates=new Map()
  for(const {date} of observations.values())dates.set(date,(dates.get(date)||0)+1)
  const primary=[...dates].sort((a,b)=>b[1]-a[1])[0]?.[0]
  await scan(keys.filter(id=>!observations.has(id) || observations.get(id).date!==primary),'S')
  return assemble(rows,origin,observations,previous)
}

export function assemble(rows,origin,observations,previous) {
  const sessions=new Map()
  for(const {date,fields} of observations.values())if(fields.length>2)sessions.set(date,(sessions.get(date)||0)+1)
  const date=[...sessions].sort((a,b)=>b[1]-a[1])[0]?.[0]
  const pack={version:1,date,directory:origin,rows:rows.map(row=>{
    const q=observations.get(ticker(row[0]))
    return q?.date===date?[...row,...q.fields]:row
  })}
  if(origin==='previous')pack.directoryDate=previous?.directory==='cninfo'?previous.date:previous?.directoryDate
  if(!validSnapshot(pack) || (previous && date<previous.date))throw Error('Incomplete or regressive A-share snapshot or expired directory')
  if(previous) {
    const prior=new Set(previous.rows.filter(r=>r.length>3).map(r=>r[0]))
    if(pack.rows.filter(r=>r.length===3&&prior.has(r[0])).length>5)throw Error('Unexpected loss of coverage')
  }
  return pack
}

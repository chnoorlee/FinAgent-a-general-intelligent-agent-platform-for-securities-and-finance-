import {esc,icon} from './ui.js'
import {stockCode} from './quotes.js'

// A page keeps only a small FIFO of completed notes. The key includes the close.
const notes=new Map(),pending=new Map()
const keyOf=(symbol,date)=>symbol+'/'+date
const validPair=(symbol,date)=>typeof symbol==='string'&&stockCode.test(symbol)&&
  typeof date==='string'&&/^20\d\d-\d\d-\d\d$/.test(date)&&!!(new Date(date).getUTCDay()%6)&&new Date(date).toISOString().slice(0,10)===date

const alerts={
  202:'同一股票的解读仍在生成，稍后可再查看。',
  409:'收盘数据已更新，请刷新页面后再查看。',
  422:'本期缺少可核验的行情，暂不能解读。',
  429:'请求过于频繁或今日额度已用完，请稍后再试。',
  502:'暂未收到有效的模型解读，请一分钟后重试。',
  503:'解读服务暂不可用，已有行情和评分不受影响。'
}
const limits={
  full:'',
  quote:'仅依据当日行情，未纳入多周期评分。',
  suspended:'当日无成交，仅说明可用数据的局限。'
}
const sections=[['summary','走势观察','technical'],['volume','成交解读','fundamental'],['risk','风险边界','shield']]
const action=label=>`<button type="button" data-insight-request class="soft">${icon('ai',16)}${label}</button>`
function message(copy,button=''){
  return `<div class="insight-line"><span>${copy}</span>${button}</div>`
}

function valid(data,symbol,date){
  const time=Date.parse(data?.generatedAt)
  return data?.symbol===symbol&&data.date===date&&data.model==='deepseek-flash'&&
    typeof data.cached==='boolean'&&typeof data.scope==='string'&&Object.hasOwn(limits,data.scope)&&
    typeof data.generatedAt==='string'&&time>=Date.parse(date+'T15:00:00+08:00')&&time<=Date.now()+300000&&
    sections.every(([field])=>{
      const text=data.note?.[field]
      return typeof text==='string'&&text.trim().length>0&&text.length<=640&&!/[<>\u0000-\u001f]/.test(text)
    })
}

function ready(data,reused){
  const time=new Date(Date.parse(data.generatedAt)+8*3600000).toISOString().slice(0,16).replace('T',' ')
  return `${limits[data.scope]?`<p class="insight-limit">${icon('info',15)}${limits[data.scope]}</p>`:''}
    <dl class="insight-lines">${sections.map(([field,title,mark])=>`<div><dt>${icon(mark,16)}${title}</dt>
      <dd>${esc(data.note[field])}</dd></div>`).join('')}</dl>
    <div class="insight-meta"><span>${icon('clock',14)}${reused||data.cached?'复用解读':'本次生成'} · ${time} 北京时间</span>
      <span>DeepSeek Flash · AI 生成，仅供研究</span></div>`
}
const loading=()=>message('<i class="loader" aria-hidden="true"></i>正在核对收盘数据并生成解读…')

export function insightPanel(item,date,compact=false){
  const symbol=item?.symbol,available=validPair(symbol,date)
  const key=keyOf(symbol,date),saved=notes.get(key)
  const state=!available?'unavailable':saved?'ready':pending.has(key)?'loading':'idle'
  const body=!available?message(alerts[422]):saved?ready(saved,true):pending.has(key)?loading():
    message('按需生成，已解读的收盘数据可直接复用。',action('生成深度解读'))
  return `<section class="card insight${compact?' insight-compact':''}" data-insight-panel data-state="${state}"
      data-symbol="${available?symbol:''}" data-date="${available?date:''}" aria-label="DeepSeek 深度解读">
    <div class="insight-head"><h3>${icon('ai',19)}DeepSeek 深度解读</h3>
      ${available?`<span><b>${esc(item.name||symbol)}</b> ${symbol} · ${date} 收盘</span>`:''}</div>
    <div class="insight-body" aria-live="polite" aria-atomic="true">${body}</div></section>`
}

function panels(panel,key){
  const all=new Set([panel,...(panel.ownerDocument?.querySelectorAll('[data-insight-panel]')||[])])
  return [...all].filter(el=>el.isConnected&&!el.closest?.('dialog:not([open])')&&keyOf(el.dataset.symbol,el.dataset.date)===key)
}
function render(panel,key,state,html){
  for(const el of panels(panel,key)){
    el.dataset.state=state
    el.querySelector('.insight-body').innerHTML=html
  }
}

async function load(api,symbol,date,active){
  const signal=AbortSignal.timeout(35000)
  for(let attempt=0;attempt<6;attempt++){
    const response=await fetch(api+'insight',{
      method:'POST',credentials:'omit',redirect:'error',referrerPolicy:'strict-origin-when-cross-origin',signal,
      headers:{'Content-Type':'application/json'},body:JSON.stringify({symbol,date})
    })
    if(response.status===200){
      const result=await response.json()
      if(!valid(result,symbol,date))throw new Error('Invalid insight',{cause:502})
      return result
    }
    if(response.status!==202||attempt===5)throw new Error('Insight unavailable',{cause:response.status})
    const seconds=Number(response.headers.get('Retry-After'))||3
    await new Promise(done=>setTimeout(done,Math.max(1,Math.min(seconds,6))*1000))
    if(!active())throw new Error('No active panels',{cause:202})
  }
}

export function requestInsight(panel,api){
  if(!panel?.isConnected)return
  const {symbol,date}=panel.dataset
  if(!validPair(symbol,date))return
  const key=keyOf(symbol,date),saved=notes.get(key)
  if(saved){
    render(panel,key,'ready',ready(saved,true))
    return
  }
  if(pending.has(key))return pending.get(key)
  render(panel,key,'loading',loading())
  const task=load(api,symbol,date,()=>panels(panel,key).length>0).then(data=>{
    notes.set(key,data)
    if(notes.size>12)notes.delete(notes.keys().next().value)
    render(panel,key,'ready',ready(data,false))
  }).catch(error=>{
    const status=Number(error?.cause)
    const text=alerts[status]||'连接中断或等待超时，请稍后再查看。'
    const button=status===409||status===422?'':action(status===202?'查看进度':'重试解读')
    render(panel,key,'error',message(text,button))
  }).finally(()=>pending.delete(key))
  pending.set(key,task)
  return task
}

if(typeof document!=='undefined')document.addEventListener('click',event=>{
  const button=event.target.closest('[data-insight-request]')
  if(!button)return
  const api=location.hostname==='chnoorlee.github.io'?'https://finagent-desk.vercel.app/api/':'/api/'
  requestInsight(button.closest('[data-insight-panel]'),api)
})

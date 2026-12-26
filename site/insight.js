import {validEvidence,coverage,evidenceTTL,beijing} from './evidence.js'
import {esc,icon,fmt,signed,tone} from './ui.js'
import {stockCode} from './quotes.js'

// A page keeps only a small FIFO of completed notes. The key includes the close.
const notes=new Map(),pending=new Map()
const keyOf=(symbol,date)=>symbol+'/'+date
const validPair=(symbol,date)=>typeof symbol==='string'&&stockCode.test(symbol)&&
  typeof date==='string'&&/^20\d\d-\d\d-\d\d$/.test(date)&&!!(new Date(date).getUTCDay()%6)&&new Date(date).toISOString().slice(0,10)===date

const alerts={
  202:'同一股票的解读仍在生成，稍后可再查看。',
  409:'收盘数据已更新，请刷新页面后再查看。',
  422:'本期缺少可核验的行情和资料，暂不能解读。',
  429:'请求过于频繁或今日额度已用完，请稍后再试。',
  502:'暂未收到有效的模型解读，请一分钟后重试。',
  503:'解读服务暂不可用，已有行情和评分不受影响。'
}
const limits={
  full:'',
  quote:'量价部分仅依据当日行情，未纳入多周期评分。',
  suspended:'当日无成交，未纳入量价与资金流向。',
  disclosures:'未取得本期有效报价，仅依据已核验的公开资料。'
}
const sections=[['summary','走势观察','technical'],['volume','成交解读','fundamental'],['risk','风险边界','shield']]
const combinedSections=[['summary','综合观察','technical'],['volume','量价与资金','fundamental'],['context','新闻与公告','report'],['risk','风险边界','shield']]
const action=label=>`<button type="button" data-insight-request class="soft">${icon('ai',16)}${label}</button>`
function message(copy,button=''){
  return `<div class="insight-line"><span>${copy}</span>${button}</div>`
}

function valid(data,symbol,date){
  const time=Date.parse(data?.generatedAt)
  return data?.symbol===symbol&&data.date===date&&data.model==='deepseek-flash'&&
    typeof data.cached==='boolean'&&typeof data.scope==='string'&&Object.hasOwn(limits,data.scope)&&
    typeof data.generatedAt==='string'&&time>=Date.parse(date+'T15:00:00+08:00')&&time<=Date.now()+300000&&
    (!data.evidence||validEvidence(data.evidence,date)&&coverage(data.evidence)>0)&&
    (data.evidence?combinedSections:sections).every(([field])=>{
      const text=data.note?.[field]
      return typeof text==='string'&&text.trim().length>0&&text.length<=640&&!/[<>\u0000-\u001f]/.test(text)
    })
}

function amount(n,sign=false){
  if(n==null)return '暂无'
  const abs=Math.abs(n),unit=abs>=1e8?1e8:abs>=1e4?1e4:1
  return (sign&&n>0?'+':'')+fmt(n/unit,2)+(unit===1e8?' 亿元':unit===1e4?' 万元':' 元')
}
const percent=n=>n==null?'暂无':signed(n,2)+'%'
const source=(row,label)=>`<a class="insight-link" target="_blank" rel="noopener noreferrer" href="${esc(row.url)}">${esc(row.source)} · ${label} ${icon('out',12)}</a>`
const missing=label=>`<span class="insight-missing">${label}暂缺，未纳入解读</span>`

function reports(f,flow,session){
  const report=f?`<div class="insight-numbers">${[['营收',f.revenue,f.revenueYoY],['归母净利润',f.profit,f.profitYoY]].map(([label,value,yoy])=>
    `<div><span>${label}</span><strong>${amount(value)}</strong><small>同比 <b class="${tone(yoy)}">${percent(yoy)}</b></small></div>`
  ).join('')}</div>${source(f,f.date+' 披露'+(f.date>session?' · 收盘后':''))}`:missing('近期财报')
  const money=flow?`<div class="insight-numbers"><div><span>主力净流入</span><strong class="${tone(flow.net)}">${amount(flow.net,true)}</strong>
    <small>占成交额 ${percent(flow.pct)}</small></div></div>${source(flow,flow.date+' 收盘')}`:missing('同日资金流')
  return `<div class="insight-facts">
    <div><h4>最新财报 ${f?`<small>截至 ${f.period} · 年内累计</small>`:''}</h4>${report}</div>
    <div><h4>资金流向 <small>数据商估算</small></h4>${money}</div>
  </div>`
}

function headlines(label,rows,session){
  function article(row){
    const stamp=row.date+(row.time?' '+row.time:'')
    const later=row.date>session||row.date===session&&row.time>'15:00'
    const when=label==='公告'?(row.time?'平台展示':'公告日'):'发布'
    return `<a class="insight-article" target="_blank" rel="noopener noreferrer" href="${esc(row.url)}">
      <span>${esc(row.title)} ${icon('out',12)}</span>
      <small>${esc(row.source)} · ${when} ${stamp}${later?'<b>收盘后</b>':''}</small></a>`
  }
  return `<div><h4>${label} <small>${rows.length?'最近 '+rows.length+' 条':'暂无核验结果'}</small></h4>
    ${rows.length?article(rows[0]):missing(label)}${rows.length>1?`<details><summary>更多${label} · ${rows.length-1} ${icon('down',13)}</summary>
      ${rows.slice(1).map(article).join('')}</details>`:''}</div>`
}
function evidenceView(data){
  const {evidence:e,date,close}=data
  if(!e)return ''
  const base=close?esc(close.source)+' · '+date+' '+esc(close.time):'暂无有效收盘报价'
  return `<section class="insight-data" aria-label="资料来源与时间">
    <div class="insight-sources"><b>${icon('layers',15)}资料核对 · ${coverage(e)}/4</b>
      <span>${beijing(e.checkedAt)} 北京时间核对</span></div>
    ${reports(e.financials,e.flow,date)}
    <div class="insight-news">${headlines('新闻',e.news,date)}${headlines('公告',e.announcements,date)}</div>
    <div class="insight-caption">行情 · ${base}。新闻与公告仅分析标题，点击可查看原文。资金口径因数据商而异，不能识别交易者身份。</div>
  </section>`
}

function savedNote(key){
  const data=notes.get(key)
  if(data?.evidence&&Date.now()-data.evidence.checkedAt>=evidenceTTL){
    notes.delete(key)
    return
  }
  return data
}
function ready(data,reused){
  const time=beijing(Date.parse(data.generatedAt)),combined=!!data.evidence
  const lines=combined?combinedSections:sections
  return `${limits[data.scope]?`<p class="insight-limit">${icon('info',15)}${limits[data.scope]}</p>`:''}
    <dl class="insight-lines${combined?' insight-combined':''}">${lines.map(([field,title,mark])=>`<div><dt>${icon(mark,16)}${title}</dt>
      <dd>${esc(data.note[field])}</dd></div>`).join('')}</dl>
    ${evidenceView(data)}
    <div class="insight-meta"><span>${icon('clock',14)}${reused||data.cached?'复用解读':'本次生成'} · ${time} 北京时间</span>
      <span>DeepSeek Flash · AI 生成，仅供研究</span></div>`
}
const loading=()=>message('<i class="loader" aria-hidden="true"></i>正在核对新闻、公告、财报和资金流向，生成综合解读…')

export function insightPanel(item,date,compact=false){
  const symbol=item?.symbol,available=validPair(symbol,date)
  const key=keyOf(symbol,date),saved=savedNote(key)
  const state=!available?'unavailable':saved?'ready':pending.has(key)?'loading':'idle'
  const body=!available?message(alerts[422]):saved?ready(saved,true):pending.has(key)?loading():
    message('按需核对新闻、公告、财报和资金流向，资料未变时可复用解读。',action('生成深度解读'))
  return `<section class="card insight${compact?' insight-compact':''}" data-insight-panel data-state="${state}"
      data-symbol="${available?symbol:''}" data-date="${available?date:''}" aria-label="DeepSeek 深度解读">
    <div class="insight-head"><h3>${icon('ai',19)}DeepSeek 深度解读</h3>
      ${available?`<span><b>${esc(item.name||symbol)}</b> ${symbol} · 参考日 ${date}</span>`:''}</div>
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
  const signal=AbortSignal.timeout(48000)
  for(let attempt=0;attempt<6;attempt++){
    const response=await fetch(api+'insight',{
      method:'POST',credentials:'omit',redirect:'error',referrerPolicy:'strict-origin-when-cross-origin',signal,
      headers:{'Content-Type':'application/json',...(attempt?{'X-FinAgent-Check':'1'}:{})},body:JSON.stringify({symbol,date})
    })
    if(response.status===200){
      const result=await response.json()
      if(!valid(result,symbol,date))throw new Error('Invalid insight',{cause:502})
      return result
    }
    if(response.status!==202||attempt===5){
      const error=new Error('Insight unavailable',{cause:response.status})
      if([422,429,502,503].includes(response.status)){
        const data=await response.json().catch(()=>null)
        if(data?.symbol===symbol&&data.date===date&&validEvidence(data.evidence,date))error.sources=data
      }
      throw error
    }
    const seconds=Number(response.headers.get('Retry-After'))||3
    await new Promise(done=>setTimeout(done,Math.max(1,Math.min(seconds,6))*1000))
    if(!active())throw new Error('No active panels',{cause:202})
  }
}

export function requestInsight(panel,api){
  if(!panel?.isConnected)return
  const {symbol,date}=panel.dataset
  if(!validPair(symbol,date))return
  const key=keyOf(symbol,date),saved=savedNote(key)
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
    const text=error.sources?.degraded?'部分来源暂时无法核对，已保留上次解读，本次未调用模型。请稍后再试。':
      alerts[status]||'连接中断或等待超时，请稍后再查看。'
    const button=status===409||status===422?'':action(status===202?'查看进度':'重试解读')
    render(panel,key,'error',message(text,button)+(error.sources?evidenceView(error.sources):''))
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

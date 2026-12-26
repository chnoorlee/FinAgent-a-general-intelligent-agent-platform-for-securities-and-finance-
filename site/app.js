import {icon, fmt, pct, esc, tone, mountains} from './ui.js'
import {chart} from './chart.js'
import {loadMarket, loadBars, universe} from './market.js'
import {liveResearch} from './research.js'
import {validateBrief} from './brief.js'
import * as view from './views.js'

const $ = (selector,base=document)=>base.querySelector(selector)
const main=$('main'), dialog=$('dialog'), nav=$('nav')
const initialFilters=()=>({industry:'',rating:'',q:'',pool:'',key:'final_score',dir:-1})
let data, stock, route, compactFilters=initialFilters(), filters=initialFilters()
let range=120, oos=false, messageTimer, fav=new Set()
function toast(message) {
  $('#toast').textContent=message
  clearTimeout(messageTimer)
  messageTimer=setTimeout(()=>$('#toast').textContent='',2400)
}
function save(key,value) {
  try {localStorage.setItem('finagent.'+key,JSON.stringify(value))}
  catch {toast('浏览器存储不可用，更改仅在本页有效')}
}
function read(key) {
  try {return JSON.parse(localStorage.getItem('finagent.'+key))}
  catch {return null}
}
function theme(dark) {
  document.documentElement.classList.toggle('dark',dark)
  $('[data-action="theme"]').innerHTML=icon(dark?'sun':'moon',19)
}

const plots=new Map()
const observer=new ResizeObserver(entries=>{
  for (const {target} of entries) if(plots.has(target)) chart(target,plots.get(target))
})
function plot(base,options) {
  const host=$('.plot',base)
  plots.set(host,options)
  observer.observe(host)
  chart(host,options)
}
function clearPlots(base) {
  for (const host of plots.keys()) if(base.contains(host)) {
    observer.unobserve(host)
    plots.delete(host)
  }
}
function drawQuote(base) {
  plot(base,{label:stock.partial?'日线价格':'收盘价',dates:stock.dates.slice(-range-1),values:stock.close.slice(-range-1),volumes:stock.volume.slice(-range-1)})
}
function drawTest() {
  const b=data.backtest
  const start=oos?b.dates.length-b.out_of_sample.days-1:0
  const relative=values=>values.slice(start).map(n=>n/values[start])
  plot(main,{dates:b.dates.slice(start),values:relative(b.strategy),compare:relative(b.benchmark),label:'策略净值',second:'等权基准',digits:3})
}
const availableStars=()=>data.stocks.filter(s=>fav.has(s.symbol)).length
function drawNav() {
  nav.innerHTML=Object.entries(view.routes).map(([key,label])=>
    (key==='desk'?'<p>研究空间</p>':key==='risk'?'<p>分析与报告</p>':'')+
    `<a href="#${key}" ${key===route?'aria-current="page"':''}>${icon(key,19)}${label}${key==='star'?`<span id="fav-count">${availableStars()}</span>`:''}</a>`
  ).join('')
}
function updateRows() {
  const f=route==='desk'?compactFilters:filters
  const rows=view.filtered(data.stocks,f,fav)
  $('#rows').innerHTML=view.table(rows,fav,f,route==='desk'?stock.symbol:'',route==='desk')
  if($('#count')) $('#count').textContent=String(rows.length)
}
function render() {
  clearPlots(main)
  if(route==='desk') {
    const more=`<a class="link" href="#screen">查看全部 ${data.stocks.length} 只 ${icon('arrow',16)}</a>`
    main.innerHTML=view.statusBar(data)+view.tape(data)+`<div class="split overview">${view.quotePanel(stock,fav,range)}${view.assessment(stock,data)}</div>${view.modelPanel(data)}
      <section class="card listing">${view.sectionTitle(icon('layers',19)+'智能选股',more)}<div id="rows"></div></section>`
    drawQuote(main)
  } else if(route==='screen'||route==='star') {
    const label=route==='star'?'自选标的':'研判标的'
    main.innerHTML=view.statusBar(data)+`<section class="card listing">${view.sectionTitle(`${label}<span id="count" aria-live="polite"></span>`,`<button class="link" data-action="csv">${icon('download',16)}导出列表</button>`)}${view.controls(data,filters,route)}<div id="rows"></div></section>`
  } else if(route==='risk') main.innerHTML=view.risk(data)
  else if(route==='test') {
    main.innerHTML=view.backtest(data.backtest,oos)
    if(data.backtest)drawTest()
  } else if(route==='report') main.innerHTML=view.report(data)
  if($('#rows')) updateRows()
}
function navigate() {
  const [page,id]=location.hash.slice(1).split('/')
  route=Object.hasOwn(view.routes,page)?page:'desk'
  const requested=data.stocks.find(s=>s.symbol===id)
  if(route==='desk'&&id&&!requested) {
    history.replaceState(null,'','#desk')
    toast('该标的未纳入本次研究，可通过搜索单独查行情')
  }
  stock=requested||stock||data.stocks[0]
  filters=initialFilters()
  if(route==='star')filters.pool='star'
  if(route==='risk')filters.pool='portfolio'
  document.title=view.routes[route]+' · FinAgent'
  $('#title').textContent=view.routes[route]
  if(dialog.open)dialog.close()
  menu(false)
  drawNav()
  render()
  window.scrollTo(0,0)
}
function showStock(symbol) {
  if(dialog.open) dialog.close()
  if(location.hash==='#desk/'+symbol)navigate()
  else location.hash='desk/'+symbol
}
function menu(open) {
  document.body.classList.toggle('open',open)
  $('#shade').hidden=!open
  $('#workspace').inert=open
  $('.mobile').setAttribute('aria-expanded',String(open))
  if(open)$('#sidebar a[aria-current]').focus()
}
function modal(title,content,wide=false) {
  clearPlots(dialog)
  dialog.classList.toggle('wide',wide)
  $('#sheet').innerHTML=`<div class="panel-title"><h2 id="dialog-title">${title}</h2><button class="icon-only" data-action="close" aria-label="关闭">${icon('close')}</button></div>${content}`
  if(!dialog.open)dialog.showModal()
  dialog.scrollTop=0
}
function showSearch() {
  modal('搜索沪深 A 股',`<label class="query">${icon('search')}<input id="query" type="search" placeholder="代码、名称或行业" aria-label="输入代码、名称或行业"></label><p class="hint">研究池外的股票请输入完整六位代码。</p><div id="results"></div>`)
  const input=$('#query')
  const results=$('#results')
  input.oninput=()=>{
    const q=input.value.trim()
    const archived=!data&&brief?view.archivedRows(brief,q):[]
    const rows=view.matching(data?.stocks||[],q)
    results.innerHTML=archived.map(s=>`<button data-lookup="${s.id.slice(2)}"><strong>${esc(s.name)}</strong><span class="code">${s.id.slice(2)}</span><span>${esc(s.industry)}</span><b>查询行情</b></button>`).join('')
      || rows.map(s=>`<button data-stock="${s.symbol}"><strong>${esc(s.name)}</strong><span class="code">${s.symbol}</span><span>${esc(s.industry)}</span><b class="${tone(s.change)}">${pct(s.change,true)}</b></button>`).join('')
      || (stockCode.test(q)?`<button data-lookup="${q}">查询 ${q} 日线 ${icon('arrow')}</button>`:'<p>研究池中没有匹配项。</p>')
  }
  input.onkeydown=e=>{
    if(e.isComposing)return
    if(e.key==='Enter')$('button',results)?.click()
    if(e.key==='ArrowDown')$('button',results)?.focus()
  }
  input.oninput()
  input.focus()
}
const stockCode=/^(?:60|68|00|30)\d{4}$/
async function lookup(code) {
  if(!stockCode.test(code))return
  modal('行情查询',`<p role="status" id="pending">正在查询 ${code}…</p>`)
  const pending=$('#pending')
  let s
  try {s=await loadBars((code[0]==='6'?'sh':'sz')+code)}
  catch {
    if(pending.isConnected&&dialog.open)pending.textContent='无法取得有效行情。请检查代码、上市状态或稍后再试。'
    return
  }
  if(!pending.isConnected||!dialog.open)return
  modal(esc(s.name)+' · '+code,`<div class="price"><b>${fmt(s.close.at(-1))}</b>
    <span class="${tone(s.change)}">${pct(s.change,true)}</span></div><div class="plot"></div>
    <p class="hint">${esc(s.source)} · ${esc(s.asOf)} · 前复权日线（元） · 成交 ${fmt(s.volume.at(-1)/10000)} 万股${s.partial?' · 盘中，可能延迟':''}</p>
    <p>此处仅展示单股行情，不更新本期评分及存档。</p><button class="link" data-action="search">继续查询 ${icon('search')}</button>`,true)
  plot(dialog,{label:'日线价格',dates:s.dates.slice(-251),values:s.close.slice(-251),volumes:s.volume.slice(-251)})
}
function indexView(n) {
  const {name,dates,values,change,source,asOf,partial}=data.indices[n]
  modal('指数行情 · '+esc(name),`<select id="index" aria-label="选择市场指数">${data.indices.map((item,i)=>`<option value="${i}" ${i===n?'selected':''}>${esc(item.name)}</option>`).join('')}</select>
    <div class="price"><b>${fmt(values.at(-1))}</b><span class="${tone(change)}">${pct(change,true)}</span></div>
    <div class="plot"></div><p class="hint">${esc(source)} · 指数日线 · ${esc(asOf)}${partial?' · 盘中，可能延迟':''}</p>`,true)
  plot(dialog,{label:name,dates:dates.slice(-251),values:values.slice(-251)})
  $('#index').onchange=e=>{indexView(Number(e.target.value));$('#index').focus()}
}
function toggleStar(symbol) {
  if(fav.has(symbol))fav.delete(symbol)
  else fav.add(symbol)
  toast(fav.has(symbol)?'已加入我的自选':'已移出自选')
  save('watch-A-v1',[...fav])
  $('#fav-count').textContent=availableStars()
  const s=data.stocks.find(i=>i.symbol===symbol)
  if(route==='star'||filters.pool==='star') updateRows()
  document.querySelectorAll(`[data-star="${symbol}"]`).forEach(b=>{
    b.setAttribute('aria-pressed',String(fav.has(symbol)))
    b.setAttribute('aria-label',(fav.has(symbol)?'移出':'加入')+'自选 '+s.name)
  })
}
function download(content,type,filename,date=data.date) {
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob(['\ufeff',content],{type:type+';charset=utf-8'}))
  a.download='FinAgent-A股-'+date+'-'+filename
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),5000)
}
function csv() {
  const stocks=view.filtered(data.stocks,filters,fav)
  if(!stocks.length)return toast('没有可导出的标的')
  const rows=stocks.map(s=>[s.asOf,s.source,s.id.toUpperCase(),s.name,s.industry,s.close.at(-1),pct(s.change),data.completed_date,pct(s.mom_20d),s.rating,(s.final_score*100).toFixed(2),pct(s.weight),s.decision_id])
  const cell=value=>'"'+String(value).replace(/^[=+@\t\r-](?!\d)/,"'$&").replaceAll('"','""')+'"'
  download(['行情时间,行情来源,代码,名称,行业,最新价,日涨跌,评分截止,20日涨跌,分档,评分,研究权重,研究编号',...rows.map(row=>row.map(cell).join(','))].join('\r\n'),'text/csv','量价研究.csv')
}

const actions={
  archive:()=>modal('收盘研究存档',view.archive(data.brief),true),
  search:showSearch,
  refresh:()=>location.reload(),
  menu:()=>menu($('#shade').hidden),
  theme:()=>{const dark=!document.documentElement.classList.contains('dark');theme(dark);save('dark',dark)},
  download:()=>data?download(view.reportText(data),'text/markdown','日报.md',data.completed_date)
    :download(view.archiveText(brief),'text/markdown','收盘研究存档.md',brief.date),
  csv,
  reset:()=>{filters=initialFilters();if(route==='star')filters.pool='star';render()},
  help:()=>{menu(false);modal('数据与方法',data?view.help(data):view.archiveHelp())},
  close:()=>dialog.close(),
  evidence:()=>modal('计算依据',view.evidence(stock,data)),
  expand:()=>{modal('行情 · '+data.date,view.quotePanel(stock,fav,range,true),true);drawQuote(dialog)}
}
function onClick(e) {
  const target=e.target.closest('button,a,[data-stock]')
  if(!target)return
  const d=target.dataset
  if(target.matches('#sidebar a')) menu(false)
  if(d.action)actions[d.action]()
  if(d.stock)showStock(d.stock)
  if(d.star)toggleStar(d.star)
  if(d.index)indexView(Number(d.index))
  if(d.lookup)lookup(d.lookup)
  if(d.range){
    range=Number(d.range)
    const expanded=dialog.open
    render()
    if(expanded)actions.expand()
    $(`[data-range="${range}"]`,expanded?dialog:main).focus({preventScroll:true})
  }
  if(d.sort){
    const f=route==='desk'?compactFilters:filters
    f.dir=f.key===d.sort?-f.dir:-1
    f.key=d.sort
    const scroll=$('.table-wrap').scrollLeft
    updateRows()
    $('.table-wrap').scrollLeft=scroll
    $(`[data-sort="${d.sort}"]`).focus({preventScroll:true})
  }
  if(d.period){oos=d.period==='oos';render();$(`[data-period="${d.period}"]`).focus({preventScroll:true})}
}
function bindWorkspace() {
  matchMedia('(min-width: 961px)').addEventListener('change',()=>menu(false))
  document.addEventListener('click',onClick)
  document.addEventListener('keydown',e=>{
    if(dialog.open||e.target.matches('input,select'))return
    if(e.key==='Escape'&&!$('#shade').hidden){menu(false);$('.mobile').focus()}
    if(e.key==='/'&&!e.ctrlKey&&!e.metaKey){e.preventDefault();menu(false);showSearch()}
  })
  dialog.onclose=()=>clearPlots(dialog)
  dialog.onclick=e=>{if(e.target===dialog)dialog.close()}
}
function init() {
  const saved=read('watch-A-v1')
  if(Array.isArray(saved))fav=new Set(saved.filter(id=>universe.some(s=>s.id.slice(2)===id)))
  $('time').textContent=data.date
  $('time').dateTime=data.date
  $('.side-art').innerHTML=mountains()
  navigate()
  $('.skip').onclick=e=>{e.preventDefault();main.focus()}
  window.addEventListener('hashchange',navigate)
  document.addEventListener('input',e=>{
    const key=e.target.dataset.filter
    if(key){filters[key]=e.target.value;updateRows()}
  })
  bindWorkspace()
}
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon))
theme(read('dark')===true)
async function getBrief() {
  try {
    const res=await fetch('./brief.json',{cache:'no-cache',signal:AbortSignal.timeout(8000)})
    if(!res.ok)return null
    const brief=await res.json()
    return validateBrief(brief)?brief:null
  } catch {return null}
}
document.addEventListener('input',e=>{
  if(!e.target.matches('[data-archive-query],[data-archive-order]'))return
  const base=e.target.closest('.archive')
  const rows=view.archivedRows(brief,$('[data-archive-query]',base).value,$('[data-archive-order]',base).value)
  $('[data-archive-count]',base).textContent=rows.length
  $('[data-archive-table]',base).innerHTML=view.archiveTable(rows)
})
function showFailure(brief) {
  const archived=brief?view.archive(brief):''
  main.innerHTML=`<section class="market-line interrupted" role="alert"><div><strong>行情暂不可用</strong><span>本次未取得足够的同期日线，报价、评分与回测暂停。</span></div>
    <button class="link" data-action="refresh">重试行情 ${icon('refresh',15)}</button></section>${archived}`
  if(brief) {
    $('#title').textContent='收盘研究存档'
    document.title='收盘研究存档 · FinAgent'
    $('time').textContent=$('time').dateTime=brief.date
    $('[data-action="download"]').disabled=false
    $('[data-archive-table]').id='closing-table'
  }
  $('.feed').textContent=brief?'历史指标':'行情中断'
  $('.side-art').innerHTML=mountains()
  nav.innerHTML=`<p>研究空间</p><a href="#content" aria-current="page">${icon('report')}${brief?'收盘研究存档':'数据状态'}</a>${brief?'<a href="#closing-table">'+icon('layers')+'个股解读</a>':''}`
  for(const b of document.querySelectorAll('[data-action]:not([data-action="download"])'))b.disabled=false
  bindWorkspace()
}
const publication=getBrief()
publication.then(brief=>{
  if(!brief||!$('#loading'))return
  $('#loading').insertAdjacentHTML('afterend',`<section class="card insight">
    <h2>${icon('ai')}DeepSeek 收盘存档 · ${esc(brief.date)}</h2>
    <p>${esc(brief.summary)}</p><p>风险观察 · ${esc(brief.risk)}</p>
    <small>历史解读由 AI 生成，尚未与本次行情核对。</small></section>`)
})
const [market,brief]=await Promise.all([loadMarket({
  spacing:375,queueMs:26000,
  progress:(n,total)=>{
    const progress=$('#loading progress')
    if(!progress)return
    progress.max=total
    progress.value=n
    if(n===1 || n%5===0 || n===total) $('#loading [role="status"]').textContent='正在检查交易日期与数据完整性　'+n+' / '+total
  }
}),publication])
try { data=liveResearch(market) }
catch(error) {
  console.warn(error.message)
  showFailure(brief)
}
if(data){
  data.brief=brief
  document.querySelectorAll('[data-action]:disabled').forEach(b=>b.disabled=false)
  init()
}

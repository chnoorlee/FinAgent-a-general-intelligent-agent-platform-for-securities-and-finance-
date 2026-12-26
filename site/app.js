import {icon, fmt, pct, change, tone, mountains} from './ui.js'
import {chart} from './chart.js'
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
  plot(base,{label:'收盘价',dates:data.dates.slice(-range-1),values:stock.close.slice(-range-1),volumes:stock.volume.slice(-range-1)})
}
function drawTest() {
  const b=data.backtest
  const start=oos?b.dates.length-b.out_of_sample.days-1:0
  const relative=values=>values.slice(start).map(n=>n/values[start])
  plot(main,{dates:b.dates.slice(start),values:relative(b.strategy),compare:relative(b.benchmark),label:'策略净值',second:'等权基准',digits:3})
}
function drawNav() {
  nav.innerHTML=Object.entries(view.routes).map(([key,label])=>
    (key==='desk'?'<p>研究空间</p>':key==='risk'?'<p>分析与报告</p>':'')+
    `<a href="#${key}" ${key===route?'aria-current="page"':''}>${icon(key,19)}${label}${key==='star'?`<span id="fav-count">${fav.size}</span>`:''}</a>`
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
    main.innerHTML=view.tape(data)+`<div class="split overview">${view.quotePanel(stock,fav,range)}${view.assessment(stock)}</div>
      <section class="card listing">${view.sectionTitle(icon('layers',19)+'智能选股',more)}<div id="rows"></div></section>`
    drawQuote(main)
  } else if(route==='screen'||route==='star') {
    const label=route==='star'?'自选标的':'研判标的'
    main.innerHTML=`<section class="card listing">${view.sectionTitle(`${label}<span id="count" aria-live="polite"></span>`,`<button class="link" data-action="csv">${icon('download',16)}导出列表</button>`)}${view.controls(data,filters,route)}<div id="rows"></div></section>`
  } else if(route==='risk') main.innerHTML=view.risk(data)
  else if(route==='test') {
    main.innerHTML=view.backtest(data.backtest,oos)
    drawTest()
  } else if(route==='report') main.innerHTML=view.report(data)
  if($('#rows')) updateRows()
}
function navigate() {
  const [page,id]=location.hash.slice(1).split('/')
  route=Object.hasOwn(view.routes,page)?page:'desk'
  stock=data.stocks.find(s=>s.symbol===id)||stock||data.stocks[0]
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
  modal('搜索研判标的',`<label class="query">${icon('search')}<input id="query" type="search" placeholder="输入代码、名称或行业" aria-label="输入代码、名称或行业"></label><div id="results"></div>`)
  const input=$('#query')
  const results=$('#results')
  input.oninput=()=>{
    const rows=view.matching(data.stocks,input.value)
    results.innerHTML=rows.map(s=>`<button data-stock="${s.symbol}"><strong>${s.name}</strong><span class="code">${s.symbol}</span><span>${s.industry}</span><b class="${tone(change(s.close))}">${pct(change(s.close),true)}</b></button>`).join('')||'<p>在本期研判标的中没有找到匹配项。</p>'
  }
  input.onkeydown=e=>{
    if(e.isComposing)return
    if(e.key==='Enter')$('button',results)?.click()
    if(e.key==='ArrowDown')$('button',results)?.focus()
  }
  input.oninput()
  input.focus()
}
function indexView(n) {
  const {name,values}=data.indices[n]
  modal('模拟指数 · '+name,`<select id="index" aria-label="选择行业指数">${data.indices.map((item,i)=>`<option value="${i}" ${i===n?'selected':''}>${item.name}</option>`).join('')}</select>
    <div class="price"><b>${fmt(values.at(-1))}</b><span class="${tone(change(values))}">${pct(change(values),true)}</span></div>
    <div class="plot"></div><p class="hint">日涨跌幅 · 近 250 个模拟交易日 · 等权计算 · 截至 ${data.date}</p>`,true)
  plot(dialog,{label:name,dates:data.dates,values})
  $('#index').onchange=e=>{indexView(Number(e.target.value));$('#index').focus()}
}
function toggleStar(symbol) {
  if(fav.has(symbol))fav.delete(symbol)
  else fav.add(symbol)
  toast(fav.has(symbol)?'已加入我的自选':'已移出自选')
  save('watch',[...fav])
  $('#fav-count').textContent=fav.size
  const s=data.stocks.find(i=>i.symbol===symbol)
  if(route==='star'||filters.pool==='star') updateRows()
  document.querySelectorAll(`[data-star="${symbol}"]`).forEach(b=>{
    b.setAttribute('aria-pressed',String(fav.has(symbol)))
    b.setAttribute('aria-label',(fav.has(symbol)?'移出':'加入')+'自选 '+s.name)
  })
}
function download(content,type,filename) {
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob(['\ufeff',content],{type:type+';charset=utf-8'}))
  a.download='FinAgent-合成数据-'+data.date+'-'+filename
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),5000)
}
function csv() {
  const stocks=view.filtered(data.stocks,filters,fav)
  if(!stocks.length)return toast('没有可导出的标的')
  // The text identifier keeps leading zeros visible even with spreadsheet auto-detection.
  const rows=stocks.map(s=>[data.date,'合成数据','DEMO-'+s.symbol,s.symbol,s.name,s.industry,s.close.at(-1),pct(change(s.close)),pct(s.mom_20d),s.rating,(s.final_score*100).toFixed(2),pct(s.weight),s.decision_id])
  download(['日期,来源,演示标识,代码,名称,行业,收盘价,日涨跌,20日涨跌,评级,评分,权重,决策编号',...rows.map(row=>row.join(','))].join('\r\n'),'text/csv','选股.csv')
}

const actions={
  search:showSearch,
  menu:()=>menu($('#shade').hidden),
  theme:()=>{const dark=!document.documentElement.classList.contains('dark');theme(dark);save('dark',dark)},
  download:()=>download(view.reportText(data),'text/markdown','日报.md'),
  csv,
  reset:()=>{filters=initialFilters();if(route==='star')filters.pool='star';render()},
  help:()=>{menu(false);modal('数据与方法',view.help(data))},
  close:()=>dialog.close(),
  evidence:()=>modal('决策依据',view.evidence(stock,data)),
  expand:()=>{modal('模拟行情 · '+data.date,view.quotePanel(stock,fav,range,true),true);drawQuote(dialog)}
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
  if(d.evidence){
    actions.evidence()
    const item=$('#signal-'+d.evidence)
    item.classList.add('highlight')
    item.scrollIntoView({block:'nearest'})
  }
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
function init() {
  const saved=read('watch')
  if(Array.isArray(saved))fav=new Set(saved.filter(id=>data.stocks.some(s=>s.symbol===id)))
  $('time').textContent=data.date
  $('time').dateTime=data.date
  $('.side-art').innerHTML=mountains()
  navigate()
  $('.skip').onclick=e=>{e.preventDefault();main.focus()}
  window.addEventListener('hashchange',navigate)
  matchMedia('(min-width: 961px)').addEventListener('change',()=>menu(false))
  document.addEventListener('click',onClick)
  document.addEventListener('input',e=>{
    const key=e.target.dataset.filter
    if(key){filters[key]=e.target.value;updateRows()}
  })
  document.addEventListener('keydown',e=>{
    if(dialog.open||e.target.matches('input,select'))return
    if(e.key==='Escape'&&!$('#shade').hidden){menu(false);$('.mobile').focus()}
    if(e.key==='/'&&!e.ctrlKey&&!e.metaKey){e.preventDefault();menu(false);showSearch()}
  })
  dialog.onclose=()=>clearPlots(dialog)
  dialog.onclick=e=>{if(e.target===dialog)dialog.close()}
}
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon))
theme(read('dark')===true)
try {
  const result=await fetch('./snapshot.json')
  if(!result.ok)throw new Error('Snapshot HTTP '+result.status)
  data=await result.json()
  if(data.mode!=='synthetic_demo'||!data.stocks.length||data.dates.at(-1)!==data.date)throw new Error('Invalid demo snapshot')
  init()
} catch(error) {
  console.error(error)
  main.innerHTML='<section class="card padded" role="alert">演示快照加载失败，请检查网络后刷新页面。<button class="link">重新加载</button></section>'
  $('button',main).onclick=()=>location.reload()
}

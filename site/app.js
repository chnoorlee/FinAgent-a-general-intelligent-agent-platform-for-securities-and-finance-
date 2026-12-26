import {ticker, stockCode, quoteBoard, comparePacks, validSnapshot} from './quotes.js'
import * as board from './board.js'
import {icon, fmt, pct, esc, tone, skyline} from './ui.js'
import {chart, chartHistory} from './chart.js'
import {loadMarket, loadBars, universe} from './market.js'
import {liveResearch} from './research.js'
import {validateBrief} from './brief.js'
import * as view from './views.js'

const $ = (selector,base=document)=>base.querySelector(selector)
const main=$('main'), dialog=$('dialog'), nav=$('nav')
const initialFilters=()=>({industry:'',rating:'',q:'',pool:'',key:'final_score',dir:-1})
let data, stock, route, brief, latestReport, compactFilters=initialFilters(), filters=initialFilters()
let averages=read('averages')!==false
let candles=read('chart')==='candle', range=120, oos=false, messageTimer, fav=new Set()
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
  plot(base,{history:averages?chartHistory(stock,data.dates,range):undefined,label:stock.partial?'日线价格':'收盘价',dates:stock.dates.slice(-range-1),values:stock.close.slice(-range-1),volumes:stock.volume.slice(-range-1),
    ...(candles?{opens:stock.opens.slice(-range-1),highs:stock.highs.slice(-range-1),lows:stock.lows.slice(-range-1)}:{})})
}
function drawTest() {
  const b=data.backtest
  const start=oos?b.dates.length-b.out_of_sample.days-1:0
  const relative=values=>values.slice(start).map(n=>n/values[start])
  plot(main,{dates:b.dates.slice(start),values:relative(b.strategy),compare:relative(b.benchmark),label:'策略净值',second:'等权基准',digits:3})
}
const availableStars=()=>fav.size
const isBoard=()=>route==='market'||route==='star'
let reportsDone=false,boardUnavailable=false
let pack,book,origin,boardState=board.boardFilters(),researchTask,failed=false
const saved=read('watch-A-v1')
if(Array.isArray(saved))fav=new Set(saved.filter(id=>typeof id==='string'&&stockCode.test(id)))
function setStatus() {
  document.title=view.routes[route]+' · FinAgent'
  $('#title').textContent=view.routes[route]
  const archived=route==='map',whole=isBoard()
  const current=whole?book:archived?brief:data
  $('time').textContent=$('time').dateTime=current?.date||''
  $('.feed').textContent=whole?(book?'行情快照':'行情核对中'):archived?'收盘存档':!data?(failed?'日线中断':'核对日线中'):data.partial?'盘中日线':'收盘日线'
  $('.feed').classList.toggle('historical',archived)
  const download=$('[data-action="download"]')
  download.disabled=!current
  const label=whole?'导出列表':archived?'导出存档':'导出日报'
  download.setAttribute('aria-label',label)
  $('span:last-child',download).textContent=label
}
function archiveBanner(){
  return `<div class="market-line"><div><span class="source">${icon('wave',17)}历史研究 · ${brief.date} 收盘</span><span>指标与评级以当期日报为准</span></div><a href="#desk" class="link">进入工作台 ${icon('arrow',15)}</a></div>`
}
function drawNav() {
  nav.innerHTML=Object.entries(view.routes).map(([key,label])=>{
    const dest=`href="#${key}"`
    const count=key==='star'?`<span id="fav-count">${availableStars()||''}</span>`:''
    return `<a ${dest} title="${label}" aria-label="${label}" ${key===route?'aria-current="page"':''}>${icon(key,18)}<span>${key==='desk'?'工作台':label}</span>${count}</a>`
  }).join('')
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
    const more=`<a class="link" href="#screen">查看研究样本 ${data.stocks.length} 只 ${icon('arrow',16)}</a>`
    main.innerHTML=view.statusBar(data)+view.tape(data)+`<div class="split overview">${view.quotePanel(stock,fav,range,false,candles,averages)}${view.assessment(stock,data)}</div>${view.modelPanel(data)}
      <section class="card listing">${view.sectionTitle(icon('layers',19)+'研究选股',more)}<div id="rows"></div></section>`
    drawQuote(main)
  } else if(route==='map') main.innerHTML=archiveBanner()+view.archive(brief)
  else if(route==='screen') {
    const label='深度研究样本'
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
  route=Object.hasOwn(view.routes,page)?page:'market'
  if(dialog.open)dialog.close()
  menu(false)
  clearPlots(main)
  filters=initialFilters()
  if(route==='risk')filters.pool='portfolio'
  drawNav()
  setStatus()
  window.scrollTo(0,0)
  if(isBoard()){
    boardState=board.boardFilters()
    main.replaceChildren()
    return renderBoard()
  }
  if(route==='map'){
    brief=latestReport
    if(brief)render()
    else main.innerHTML=reportsDone?'<p role="alert">收盘存档暂不可用，请刷新重试。</p>':'<p role="status">正在读取收盘存档…</p>'
    return
  }
  if(!data){
    main.innerHTML=loading
    $('#loading [role="status"]').textContent='核对深度研究样本日线 · 30 只股票与 4 个指数'
    $('.load-meter').hidden=false
    if(brief)main.insertAdjacentHTML('beforeend',archiveBanner()+view.archive(brief))
    if(failed)return showFailure()
    researchTask??=startResearch()
    return
  }
  const requested=data.stocks.find(s=>s.symbol===id)
  if(route==='desk'&&id&&!requested) {
    history.replaceState(null,'','#desk')
    updateLink()
    if(stockCode.test(id))lookup(id)
    else toast('无效研究代码')
  }
  stock=requested||stock||data.stocks[0]
  render()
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
  if(open)($('#sidebar a[aria-current][href]')||$('.mobile')).focus()
}
function modal(title,content,wide=false) {
  clearPlots(dialog)
  dialog.classList.toggle('wide',wide)
  $('#sheet').innerHTML=`<div class="panel-title"><h2 id="dialog-title">${title}</h2><button class="icon-only" data-action="close" aria-label="关闭">${icon('close')}</button></div>${content}`
  if(!dialog.open)dialog.showModal()
  dialog.scrollTop=0
}
function showSearch() {
  modal('搜索沪深京 A 股',`<label class="query">${icon('search')}<input id="query" type="search" placeholder="名称、代码、拼音首字母或研究行业" aria-label="搜索股票"></label><p class="hint" id="search-info"></p><div id="results"></div>`)
  const input=$('#query'),results=$('#results')
  input.oninput=()=>{
    const q=input.value.trim()
    const pool=universe.filter(s=>s.industry.includes(q)||s.id.includes(q)||s.shortName.includes(q))
    const hits=book?board.matches(book.rows,q):[]
    const rows=hits.length?hits:pool.map(s=>book?.byCode.get(s.id.slice(2))||{symbol:s.id.slice(2),name:s.shortName,board:s.industry})
    $('#search-info').textContent=(book?'沪深京 · ':'目录加载中 · ')+rows.length+' 项匹配'+(rows.length>40?'，显示前 40 项':'')
    results.innerHTML=rows.slice(0,40).map(s=>`<button data-lookup="${s.symbol}"><strong>${esc(s.name)}</strong><span class="code">${s.symbol}</span><span>${esc(s.board)}</span><b class="${tone(s.change)}">${s.change==null?(book?board.boardName(s):'查行情'):pct(s.change,true)}</b></button>`).join('')
      || (stockCode.test(q)?`<button data-lookup="${q}">查询 ${q} 日线 ${icon('arrow')}</button>`:'<p>未找到匹配的股票。</p>')
  }
  input.onkeydown=e=>{
    if(e.isComposing)return
    if(e.key==='Enter')$('button',results)?.click()
    if(e.key==='ArrowDown')$('button',results)?.focus()
  }
  input.oninput()
  input.focus()
}
async function lookup(code) {
  if(!stockCode.test(code))return
  const item=book?.byCode.get(code)
  const scored=universe.some(s=>s.id===ticker(code))&&(!data||data.stocks.some(s=>s.symbol===code))
  const title=item?esc(item.name)+' · '+code:'行情查询 · '+code
  const info=item?board.detail(book,item,fav,scored):''
  modal(title,info+`<div id="pending" role="status">正在读取日线…</div>`,true)
  const pending=$('#pending')
  let s
  try {s=await loadBars(ticker(code))}
  catch {
    if(pending.isConnected&&dialog.open)pending.innerHTML=`日线暂不可用。<button class="link" data-lookup="${code}">重新获取</button>`
    return
  }
  if(!pending.isConnected||!dialog.open)return
  pending.outerHTML=`<div class="daily-label"><b>${esc(s.name)} · ${s.adjusted===false?'不复权':'前复权'}日线</b>
    <span>${fmt(s.close.at(-1))} 元 <span class="${tone(s.change)}">${s.change==null?'涨跌幅暂无':pct(s.change,true)}</span></span></div><div class="plot"></div>
    <p class="hint">${esc(s.source)} · ${esc(s.asOf)} · 成交 ${fmt(s.volume.at(-1)/10000)} 万股${s.partial?' · 盘中，可能延迟':''}${item&&s.dates.at(-1)<book.date?' · 日线早于快照':''}</p>
    <button class="link" data-action="search">继续查询 ${icon('search')}</button>`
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
  $('#fav-count').textContent=availableStars()||''
  const s=book?.byCode.get(symbol)||data?.stocks.find(i=>i.symbol===symbol)
  if(isBoard()&&book)updateBoardTable()
  else if($('#rows')&&filters.pool==='star') updateRows()
  document.querySelectorAll(`[data-star="${symbol}"]`).forEach(b=>{
    b.setAttribute('aria-pressed',String(fav.has(symbol)))
    b.setAttribute('aria-label',(fav.has(symbol)?'移出':'加入')+'自选 '+(s?.name||symbol))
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
  archive:()=>{location.hash='map'},
  averages:()=>{
    averages=!averages
    save('averages',averages)
    for(const panel of document.querySelectorAll('.chart-panel')){
      $('[data-action="averages"]',panel).setAttribute('aria-pressed',String(averages))
      $('.averages',panel).hidden=!averages
      drawQuote(panel)
    }
  },
  search:showSearch,
  refresh:()=>location.reload(),
  menu:()=>menu($('#shade').hidden),
  theme:()=>{const dark=!document.documentElement.classList.contains('dark');theme(dark);save('dark',dark)},
  download:()=>isBoard()?boardCsv():data&&route!=='map'?download(view.reportText(data),'text/markdown','日报.md',data.completed_date)
    :download(view.archiveText(brief),'text/markdown','收盘研究存档.md',brief.date),
  csv,
  reset:()=>{filters=initialFilters();render()},
  help:()=>{menu(false);modal('数据与方法',isBoard()?boardHelp:data?view.help(data):view.archiveHelp())},
  close:()=>dialog.close(),
  evidence:()=>modal('计算依据',view.evidence(stock,data)),
  expand:()=>{modal('行情 · '+data.date,view.quotePanel(stock,fav,range,true,candles,averages),true);drawQuote(dialog)}
}
function onClick(e) {
  const target=e.target.closest('button,a,[data-stock]')
  if(!target)return
  const d=target.dataset
  if(target.closest('header') && d.action!=='menu')menu(false)
  if(d.group||d.order||d.page)return boardAction(d)
  if(d.action)actions[d.action]()
  if(d.note)modal('个股收盘解读',view.stockNote(brief,d.note))
  if(d.heat){
    const panel=target.closest('.heatmap')
    panel.innerHTML=view.heatmap(brief,Number(d.heat))
    $('[aria-pressed="true"]',panel).focus({preventScroll:true})
  }
  if(d.chart){
    candles=d.chart==='candle'
    save('chart',d.chart)
    for(const panel of document.querySelectorAll('.chart-panel')){
      for(const btn of panel.querySelectorAll('[data-chart]'))btn.setAttribute('aria-pressed',String(btn.dataset.chart===d.chart))
      drawQuote(panel)
    }
  }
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
const boardHelp='<p>沪深京 A 股目录取自巨潮资讯的 A 股代码段，不含 B 股、存托凭证及旧北交所代码。只统计当天有有效记录的证券。无成交不计入涨跌，未获报价的候选代码可通过搜索或筛选查找。</p><p>腾讯财经批量报价，缺失或校验异常时向新浪财经重查。价格单位为元，1 手按 100 股换算。涨跌幅按最新价与行情源昨收参考价计算。分批快照并非同步逐笔数据，时间为北京时间。</p><p>全市场可搜索、排序、自选和查看个股。工作台的评分、回测与 AI 日报使用固定的 30 只研究样本和 4 个指数，缺失数据时缩小范围或暂停。仅供研究，行情可能延迟。</p>'
const loading=$('#loading').outerHTML
function boardRows(){
  return board.selectRows(book,boardState,fav,route==='star')
}
function updateBoardTable(){
  const holder=$('#board-rows')
  if(!holder)return
  const left=$('.table-wrap',holder)?.scrollLeft||0
  holder.innerHTML=board.boardTable(boardRows(),boardState,fav,route==='star')
  const wrap=$('.table-wrap',holder)
  if(wrap)wrap.scrollLeft=left
  for(const el of document.querySelectorAll('.venues [data-group]'))el.setAttribute('aria-pressed',String(el.dataset.group===boardState.group))
}
function renderBoard(){
  setStatus()
  if(!book){
    main.innerHTML=boardUnavailable?'<p role="alert">暂无通过校验的快照，请刷新重试。</p>':loading
    return
  }
  if(!$('#board-rows'))main.innerHTML=board.boardShell(boardState,route==='star')
  const missing=book.rows.filter(s=>!s.time).length
  const now=new Date(Date.now()+8*3600000)
  const clock=now.toISOString().slice(11,16)
  const age=Date.now()-Date.parse(book.date+'T'+book.to+'+08:00')
  const active=now.getUTCDay()%6 && ((clock>='09:30'&&clock<'11:45')||(clock>='13:00'&&clock<'15:15'))
  const old=age>(active?15*60000:72*3600000)
  $('#quote-status').innerHTML=`<div><span class="source">${icon('wave',16)}${book.providers} · ${book.from} – ${book.to}</span>
    <span>${old?'可能滞后 · ':''}${origin} · 北京时间${book.directory==='previous'?' · 沿用上期目录':''}</span></div>
    <button class="link" data-action="missing">未获报价 ${missing} 只 ${icon('chevron',14)}</button>`
  if($('#summary'))$('#summary').innerHTML=board.summary(book)
  updateBoardTable()
}
function boardAction({group,order,page}) {
  const f=boardState
  f.page=Number(page)||1
  if(group)f.group=group
  if(order){
    f.dir=f.sort===order?-f.dir:order==='symbol'?1:-1
    f.sort=order
  }
  updateBoardTable()
  if(page)$('.all-list').scrollIntoView({block:'start'})
  if(order)$('[data-order="'+order+'"]').focus({preventScroll:true})
}
actions.missing=()=>{
  boardState=board.boardFilters()
  boardState.state='missing'
  main.replaceChildren()
  renderBoard()
  $('#board-state').focus()
}
function boardCsv(){
  const rows=boardRows()
  if(!rows.length)return toast('没有可导出的标的')
  const lines=rows.map(s=>[s.id.toUpperCase(),s.name,s.board,s.time?book.date+' '+s.time:'',s.source,
    s.price||board.boardName(s),s.change==null?'':pct(s.change),s.previous,s.open,s.high,s.low,s.lots,s.amount].join(','))
  download(['代码,名称,板块,行情时间,来源,最新价,涨跌幅,昨收,今开,最高,最低,成交量（手）,成交额（元）',...lines].join('\r\n'),'text/csv',route==='star'?'自选.csv':'沪深京行情.csv',book.date)
}
document.addEventListener('input',e=>{
  const key=e.target.dataset.filter
  if(key){filters[key]=e.target.value;updateRows()}
  if(e.target.id==='board-query'||e.target.id==='board-state'){
    boardState[e.target.id==='board-query'?'q':'state']=e.target.value
    boardAction({})
  }
})
document.addEventListener('change',e=>{
  if(e.target.matches('[data-page-select]'))boardAction({page:e.target.value})
})
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon))
theme(read('dark')!==false)
$('.skyline').innerHTML=skyline()
function updateLink(){
  const link=$('.main-link')
  const hash=location.hash.slice(1)
  link.hash=Object.hasOwn(view.routes,hash)||/^desk\/\d{6}$/.test(hash)?hash:''
}
if(location.hostname==='chnoorlee.github.io'){
  $('.main-link').hidden=false
  updateLink()
  window.addEventListener('hashchange',updateLink)
}
$('.skip').onclick=e=>{e.preventDefault();main.focus()}
drawNav()
bindWorkspace()
for(const b of document.querySelectorAll('[data-action]:not([data-action="download"])'))b.disabled=false

async function getBrief(url) {
  try {
    const res=await fetch(url,{cache:'no-cache',signal:AbortSignal.timeout(6500)})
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
function showFailure() {
  const status=$('#loading')
  if(status)status.outerHTML=`<section class="market-line interrupted" role="alert"><div><strong>研究日线暂不可用</strong><span>同期日线不足，评分与回测暂停。</span></div>
    <a class="link" href="#market">查看全市场 ${icon('arrow',15)}</a><button class="link" data-action="refresh">重试日线 ${icon('refresh',15)}</button></section>`
}
async function startResearch() {
  const result=await loadMarket({
    spacing:375,queueMs:31000,
    progress:(n,total)=>{
      const progress=$('#loading progress')
      if(!progress||isBoard())return
      progress.max=total
      progress.value=n
      $('#loading .load-meter span').textContent=n+' / '+total
    }
  })
  try {data=liveResearch(result);data.brief=latestReport}
  catch(error) {console.warn(error.message);failed=true}
  if(!isBoard()&&route!=='map'){
    if(failed){setStatus();showFailure()}
    else if(dialog.open)dialog.addEventListener('close',()=>{if($('#loading')&&!isBoard())navigate()},{once:true})
    else navigate()
  }
}
async function reports(){
  const result=await Promise.all([getBrief('./brief.json'),location.pathname==='/'?getBrief('/api/brief'):null])
  reportsDone=true
  latestReport=brief=result.filter(Boolean).sort((a,b)=>b.date.localeCompare(a.date)||b.generatedAt.localeCompare(a.generatedAt))[0]
  if(data)data.brief=brief
  if(route==='map'){
    setStatus()
    if(brief)render()
    else main.innerHTML='<p role="alert">收盘存档暂不可用，请稍后重试。</p>'
  }else if(!isBoard()&&brief){
    if(!data&&!$('.archive'))main.insertAdjacentHTML('beforeend',archiveBanner()+view.archive(brief))
    else if(data&&!dialog.open)render()
  }
}
function adopt(next,label) {
  if(!validSnapshot(next))return false
  if(!pack||comparePacks(next,pack)>=0) {
    boardUnavailable=false
    pack=next
    book=quoteBoard(pack)
    origin=label
    if(isBoard())renderBoard()
    $('#query')?.oninput()
    return true
  }
  return false
}
async function requestPack(url,ms,label){
  try{
    const res=await fetch(url,{credentials:'omit',signal:AbortSignal.timeout(ms),redirect:'error'})
    if(!res.ok)return false
    const key=res.headers.get('x-finagent-source')
    const source={providers:'行情快照',unchanged:'未取得更新，沿用快照',published:'收盘存档',cached:'服务端缓存',bundled:'随站快照',fallback:'更新受阻，沿用快照'}
    return adopt(await res.json(),label||source[key]||'行情快照')
  }catch{return false}
}
let refreshing=false
async function refreshBoard(){
  if(refreshing)return
  refreshing=true
  const api=location.hostname==='chnoorlee.github.io'?'https://finagent-desk.vercel.app/api/market':'/api/market'
  const ok=await requestPack(api,27000)
  if(!ok && !await requestPack('https://raw.githubusercontent.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/finagent-market/site/quotes.json',5500,'备份收盘快照')){
    if(!book)await requestPack('./quotes.json',7000,'随站快照')
    if(book){
      origin='更新受阻，沿用快照'
      if(isBoard())renderBoard()
    }else{
      boardUnavailable=true
      if(isBoard())renderBoard()
    }
  }
  refreshing=false
}
window.addEventListener('hashchange',navigate)
navigate()
reports()
requestPack('./quotes.json',7000,'随站快照 · 正在核对').then(()=>refreshBoard())
// Refresh only a visible board. Requests are shared by the edge cache.
setInterval(()=>{
  if(document.hidden||!isBoard()||dialog.open)return
  const local=new Date(Date.now()+8*3600000)
  const t=local.toISOString().slice(11,16)
  if(local.getUTCDay()%6&&t>='09:30'&&t<='16:30')refreshBoard()
},180000)

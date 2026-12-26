import {ticker, stockCode, quoteBoard, comparePacks, validSnapshot} from './quotes.js'
import * as board from './board.js'
import {icon, fmt, pct, esc, tone, skyline} from './ui.js'
import {chart, sessionAverages} from './chart.js'
import {loadBars,benchmarks} from './market.js'
import {decodeStudy} from './study.js'
import {mountLab,labCSV} from './lab.js'
import * as desk from './desk.js'
import {insightPanel,requestInsight} from './insight.js'
import {validateBrief} from './brief.js'
import * as view from './views.js'

const $ = (selector,base=document)=>base.querySelector(selector)
const main=$('main'), dialog=$('dialog'), nav=$('nav')
let study,stock,route,brief,selected,cleanup,studyTask,indicesTask,indices=[],generation=0
const pages=location.hostname==='chnoorlee.github.io'
const api=pages?'https://finagent-desk.vercel.app/api/':'/api/'
const backup=pages?'./':'https://chnoorlee.github.io/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/'
let averages=read('averages')!==false
let candles=read('chart')==='candle', range=120, messageTimer, fav=new Set()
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
  plot(base,{sessionMA:averages?stock.sessionMA:undefined,label:stock.partial?'日线价格':'收盘价',dates:stock.dates.slice(-range-1),values:stock.close.slice(-range-1),volumes:stock.volume.slice(-range-1),
    ...(candles?{opens:stock.opens.slice(-range-1),highs:stock.highs.slice(-range-1),lows:stock.lows.slice(-range-1)}:{})})
}
const availableStars=()=>fav.size
const isBoard=()=>route==='market'||route==='star'||route==='map'
let indexCheckedAt=0,checkedAt=0,checkedAgainst
let reportsDone=false,boardUnavailable=false,studyFailed=false,fromBackup=false
let pack,book,closeBook,publishedDate,origin,boardState=board.boardFilters()
const saved=read('watch-A-v1')
if(Array.isArray(saved))fav=new Set(saved.filter(id=>typeof id==='string'&&stockCode.test(id)))
function setStatus() {
  document.title=view.routes[route]+' · FinAgent'
  $('#title').textContent=view.routes[route]
  const archived=route==='archive',whole=isBoard()
  const current=whole?book:archived?brief:study
  $('time').textContent=$('time').dateTime=current?.date||''
  const stale=study&&(study.date<book?.date||Date.now()-Date.parse(study.date+'T15:00:00+08:00')>72*3600000)
  $('.feed').textContent=whole?(book?'行情快照':'行情核对中'):archived?'历史存档':!study?(studyFailed?'研究暂缺':'核对中'):
    (fromBackup?'备用快照 · ':stale?'可能滞后 · ':'')+'收盘评分 '+study.scores.length+' 只'
  const olderDirectory=!whole&&!archived&&study&&study.directoryDate<study.date
  if(olderDirectory)$('.feed').textContent+=' · 目录 '+study.directoryDate
  $('.feed').classList.toggle('historical',archived||!whole&&(fromBackup||stale||!!olderDirectory))
  const download=$('[data-action="download"]')
  download.disabled=!current
  const label=whole?'导出列表':archived?'导出存档':({screen:'导出选股',risk:'导出组合',test:'导出净值'})[route]||'导出日报'
  download.setAttribute('aria-label',label)
  $('span:last-child',download).textContent=label
}
function showArchive(){
  if(!brief){
    main.innerHTML=reportsDone?'<p role="alert">收盘存档暂不可用，请刷新重试。</p>':'<p role="status">正在读取收盘存档…</p>'
    return
  }
  main.innerHTML=`<div class="market-line"><div><span class="source">${icon('ai',17)} DeepSeek · ${brief.date} 收盘</span>
    <span>历史存档 · 当期研究池 ${Object.keys(brief.stocks).length} 只</span></div>
    <a href="#map" class="link">全市场深度解读 ${icon('arrow',15)}</a></div>`+view.archive(brief)
}
function drawNav() {
  nav.innerHTML=Object.entries(view.routes).filter(([key])=>key!=='archive').map(([key,label])=>{
    const dest=`href="#${key}"`
    const count=key==='star'?`<span id="fav-count">${availableStars()||''}</span>`:''
    return `<a ${dest} title="${label}" aria-label="${label}" ${key===route?'aria-current="page"':''}>${icon(key,18)}<span>${label}</span>${count}</a>`
  }).join('')
}
async function fetchStudy(){
  const previous=study?.date
  let verified=false
  for(const url of [api+'study',backup+'study.json']){
    try{
      const res=await fetch(url,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(11500)})
      if(!res.ok)continue
      const decoded=decodeStudy(await res.json())
      const alternate=url!==api+'study'||res.headers.get('x-finagent-source')==='cached'
      if(!study||decoded.date>study.date){
        study=decoded
        fromBackup=alternate
        verified=true
      }else if(decoded.date===study.date){
        if(!verified||!alternate)fromBackup=alternate
        verified=true
      }
      // Avoid a second transfer for a fresh release. If the API only saw an
      // older slot, the independently deployed Pages copy may be ahead.
      const expected=book?.date||new Date(Date.now()+8*3600000).toISOString().slice(0,10)
      if(!alternate&&decoded.date>=expected&&decoded.date>=(previous||''))break
    }catch{ /* Try the independently validated Pages copy. */ }
  }
  studyFailed=!verified
  if(!verified&&study)fromBackup=true
  return study
}
function needsResearch(){
  return !study||checkedAgainst!==book?.date||Date.now()-checkedAt>=(fromBackup?60000:300000)
}
function research(){
  if(!needsResearch())return Promise.resolve(study)
  return studyTask??=fetchStudy().finally(()=>{
    studyTask=null
    checkedAt=Date.now()
    checkedAgainst=book?.date
    if(!isBoard()&&route!=='archive')setStatus()
  })
}
function showQuote(){
  const base=$('#desk-chart')
  clearPlots(base)
  base.innerHTML=view.quotePanel(stock,fav,range,false,candles,averages)
  drawQuote(base)
}
// The live board may already show a later, still-open session. Only pass a
// completed date. The endpoint independently verifies the same stock and close.
function stockInsight(code,compact=false){
  const date=publishedDate&&(!study||publishedDate>=study.date)?publishedDate:study?.date
  if(date&&date!==closeBook?.date){
    return insightPanel(study?.byCode.get(code)||book?.byCode.get(code),date,compact)
  }
  if(closeBook&&(!study||closeBook.date>=study.date)){
    const row=closeBook.byCode.get(code)
    return insightPanel(row,closeBook.date,compact)
  }
  return insightPanel(study?.byCode.get(code),study?.date,compact)
}
async function renderDesk(id,revision,requested){
  const code=selected=id||selected||study.scores[0].symbol
  stock=null
  const item=study.byCode.get(code)
  main.innerHTML=`<div class="market-line"><div><span class="source">${icon('wave',16)}${esc(item?.name||code)} · ${item?.rank?fmt(item.score,1)+' 分':'未评分'}</span>
    <span>${item?.rank?'全市场第 '+fmt(item.rank,0)+' / '+fmt(study.scores.length,0)+' 名':esc(item?.reason||'当前目录未收录')}</span></div>
    <button class="link" data-action="search">${icon('search',16)}切换股票</button></div>
    <div id="desk-indices"></div>
    <div class="split overview"><div id="desk-chart"><section class="card padded"><p role="status">正在核对 ${code} 的日线…</p></section></div>
      ${desk.assessment(study,code)}</div>
    ${stockInsight(code)}
    <div class="model-jump"><div><strong>滚动训练 · ${study.model.trainingWeeks} 周</strong>
      已兑现收益截至 ${study.model.trainedThrough} · ${fmt(study.model.samples,0)} 条训练记录</div>
      <a class="link" href="#test">${study.backtest.oos_passes_gate?'查看样本外验证':'策略未通过样本外验证'} ${icon('arrow',16)}</a></div>`
  if(requested===code)requestInsight($('[data-insight-panel]',main),api)
  if(Date.now()-indexCheckedAt>180000){
    indicesTask=null
    indexCheckedAt=Date.now()
  }
  indicesTask??=Promise.all(benchmarks.map(async ({id,name})=>{
    try{
      const bars=await loadBars(id)
      return {...bars,name,values:bars.close}
    }catch{return null}
  })).then(list=>list.filter(Boolean))
  indicesTask.then(list=>{
    if(revision!==generation)return
    if(!list.length)indicesTask=null
    indices=list
    const latest=indices.map(s=>s.dates.at(-1)).sort().at(-1)
    indices=indices.filter(s=>s.dates.at(-1)===latest)
    if(indices.length)$('#desk-indices').innerHTML=`<p class="hint">指数日线 · ${latest}${indices.some(s=>s.partial)?' · 盘中，可能延迟':''}</p>`+view.tape({indices})
  })
  let bars
  try{bars=await loadBars(ticker(code))}catch{
    if(revision===generation)$('#desk-chart').innerHTML=`<section class="card padded"><p role="alert">${code} 日线暂不可用。收盘评分独立更新。</p>
      <button class="soft" data-stock="${code}" data-retry>重试日线</button></section>`
    return
  }
  if(revision!==generation)return
  let calendar=study.calendar
  if(bars.dates.at(-1)>study.date){
    const benchmark=(await indicesTask)?.find(s=>s.id==='sh000300')
    if(revision!==generation)return
    if(benchmark)calendar=calendar.concat(benchmark.dates.filter(d=>d>study.date))
  }
  stock={...bars,sessionMA:sessionAverages(bars,calendar),symbol:code,industry:book?.byCode.get(code)?.board||'沪深京 A 股'}
  showQuote()
}
async function navigate(requested) {
  const revision=++generation
  const [page,id]=location.hash.slice(1).split('/')
  route=Object.hasOwn(view.routes,page)?page:'market'
  if(dialog.open)dialog.close()
  menu(false)
  clearPlots(main)
  cleanup?.()
  cleanup=null
  drawNav()
  setStatus()
  window.scrollTo(0,0)
  if(isBoard()){
    boardState=board.boardFilters()
    main.replaceChildren()
    return renderBoard()
  }
  if(route==='archive')return showArchive()
  if(needsResearch()){
    main.innerHTML=loading
    $('#loading [role="status"]').textContent='核对沪深京收盘评分与历史回测…'
    await research()
    if(generation!==revision)return
    setStatus()
    if(!study){
      main.innerHTML='<section class="market-line" role="alert">暂无通过校验的全市场研究结果。<button class="link" data-action="refresh">重试</button><a class="link" href="#market">查看行情</a></section>'
      return
    }
  }
  if(route==='desk'){
    if(id&&!stockCode.test(id)){
      history.replaceState(null,'','#desk')
      updateLink()
      toast('无效研究代码')
    }
    return renderDesk(stockCode.test(id)?id:null,revision,requested)
  }
  if(route==='report')main.innerHTML=desk.report(study,brief)
  else cleanup=mountLab(main,route,study,fav,book)
}
function showStock(symbol,analyze) {
  if(!stockCode.test(symbol))return
  if(dialog.open) dialog.close()
  if(location.hash!=='#desk/'+symbol){
    history.pushState(null,'','#desk/'+symbol)
    if(pages)updateLink()
  }
  navigate(analyze?symbol:undefined)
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
  modal('搜索沪深京 A 股',`<label class="query">${icon('search')}<input id="query" type="search" placeholder="名称、代码或拼音首字母" aria-label="搜索股票"></label><p class="hint" id="search-info"></p><div id="results"></div>`)
  const input=$('#query'),results=$('#results')
  input.oninput=()=>{
    const q=input.value.trim()
    const rows=book?board.matches(book.rows,q):[...study?.byCode.values()||[]].filter(s=>
      (s.id+' '+s.letters+' '+s.name).toLowerCase().includes(q.toLowerCase()))
    $('#search-info').textContent=(book?'沪深京 · ':'目录加载中 · ')+rows.length+' 项匹配'+(rows.length>40?'，显示前 40 项':'')
    results.innerHTML=rows.slice(0,40).map(s=>`<button data-lookup="${s.symbol}"><strong>${esc(s.name)}</strong><span class="code">${s.symbol}</span><span>${esc(s.board||"收盘研究")}</span><b class="${tone(s.change)}">${s.change==null?(book?board.boardName(s):'查行情'):pct(s.change,true)}</b></button>`).join('')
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
async function lookup(code,analyze) {
  if(!stockCode.test(code))return
  const item=book?.byCode.get(code)
  const title=item?esc(item.name)+' · '+code:'行情查询 · '+code
  const info=item?board.detail(book,item,fav):''
  const early=publishedDate&&(item||study?.byCode.has(code))?stockInsight(code,true):''
  modal(title,info+`<div id="lookup-model" role="status">读取全市场评分…</div>${early}<div id="pending" role="status">正在读取日线…</div>`,true)
  const model=$('#lookup-model')
  if(early&&analyze)requestInsight($('[data-insight-panel]',dialog),api)
  const current=isBoard()||!study?research():Promise.resolve(study)
  current.then(result=>{
    if(!model.isConnected||!dialog.open)return
    model.innerHTML=(result?desk.summary(result,code):'<p class="hint">暂无通过校验的评分</p>')+(early?'':stockInsight(code,true))
    if(!early&&analyze)requestInsight($('[data-insight-panel]',model),api)
  })
  const pending=$('#pending')
  let s
  try {s=await loadBars(ticker(code))}
  catch {
    if(pending.isConnected&&dialog.open)pending.innerHTML=`日线暂不可用。<button class="link" data-lookup="${code}" data-retry>重新获取</button>`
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
  const {name,dates,values,change,source,asOf,partial}=indices[n]
  modal('指数行情 · '+esc(name),`<select id="index" aria-label="选择市场指数">${indices.map((item,i)=>`<option value="${i}" ${i===n?'selected':''}>${esc(item.name)}</option>`).join('')}</select>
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
  const s=book?.byCode.get(symbol)||study?.byCode.get(symbol)
  if(isBoard()&&book)updateBoardTable()
  else main.dispatchEvent(new Event('labfavorites'))
  document.querySelectorAll(`[data-star="${symbol}"]`).forEach(b=>{
    b.setAttribute('aria-pressed',String(fav.has(symbol)))
    b.setAttribute('aria-label',(fav.has(symbol)?'移出':'加入')+'自选 '+(s?.name||symbol))
  })
}
function download(content,type,filename,date=study.date) {
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob(['\ufeff',content],{type:type+';charset=utf-8'}))
  a.download='FinAgent-A股-'+date+'-'+filename
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),5000)
}
function downloadResearch(){
  if(isBoard())return boardCsv()
  if(route==='archive')return download(view.archiveText(brief),'text/markdown','收盘研究存档.md',brief.date)
  if(['screen','test','risk'].includes(route)){
    const csv=labCSV(main,study,route)
    return csv?download(csv,'text/csv',view.routes[route]+'.csv'):toast('没有可导出的数据')
  }
  download(desk.reportText(study,brief),'text/markdown','日报.md')
}
const actions={
  archive:()=>{location.hash='archive'},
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
  download:downloadResearch,
  help:()=>{menu(false);modal('数据与方法',boardHelp)},
  close:()=>dialog.close(),
  evidence:()=>modal('计算依据',desk.evidence(study,selected)),
  expand:()=>{modal('行情 · '+stock.dates.at(-1),view.quotePanel(stock,fav,range,true,candles,averages),true);drawQuote(dialog)}
}
function onClick(e) {
  const target=e.target.closest('button,a,[data-stock]')||e.target.closest('.insight-board tbody tr')?.querySelector('[data-lookup]')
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
  if(d.stock)showStock(d.stock,!target.hasAttribute('data-retry')&&!target.closest('#lookup-model'))
  if(d.star)toggleStar(d.star)
  if(d.index)indexView(Number(d.index))
  if(d.lookup)lookup(d.lookup,!target.hasAttribute('data-retry'))
  if(d.range){
    range=Number(d.range)
    const expanded=dialog.open
    showQuote()
    if(expanded)actions.expand()
    $(`[data-range="${range}"]`,expanded?dialog:main).focus({preventScroll:true})
  }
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
const boardHelp='<p>沪深京 A 股目录取自巨潮资讯的 A 股代码段，不含 B 股、存托凭证及旧北交所代码。只统计当天有有效记录的证券。无成交不计入涨跌，未获报价的候选代码可通过搜索或筛选查找。</p><p>腾讯财经批量报价，缺失或校验异常时向新浪财经重查。价格单位为元，1 手按 100 股换算。涨跌幅按最新价与行情源昨收参考价计算。分批快照并非同步逐笔数据，时间为北京时间。</p><p>全市场评分由横截面岭回归计算，输入为两个周期的动量、日波动率、最大回撤和量比。使用腾讯财经、东方财富前复权日线或新浪财经日线及复权因子，要求最近连续 61 个交易日有成交。分数为同日相对排名，缺失值不补零。</p><p>点选个股后，系统核对近期新闻和公告标题、最新已披露财报、同交易日主力净流入以及收盘指标，交给 DeepSeek 综合解读。只发送公开标题、日期及指标，标题可能包含公司名。检索结果可能遗漏，未核实的栏目会标为暂缺。资料最多缓存五分钟，重新点选时核对，模型输入未变则复用解读。</p><p>新闻按证券简称或个股资讯页关联，限最近九十天。公告按代码匹配，限最近一百八十天，东方财富标注平台展示时间，新浪财经标注公告日。两项各展示至多三条。财报取最近披露的年内累计值。资金流为东方财富或新浪财经的分类统计，分单口径可能不同。收盘后的信息仅作后续背景，全部时间为北京时间。</p><p>研究按收盘更新，与盘中快照分开显示。云端每日计算后清理日线，行情与研究各保留最近两期轮换快照。回测使用当前股票目录，存在幸存者偏差，未还原退市股票或实际成交限制。仅供研究。</p>'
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
    <span>${old?'可能滞后 · ':''}${origin} · 北京时间${book.directory==='previous'?' · 沿用 '+book.directoryDate+' 目录':''}</span></div>
    <button class="link" data-action="missing">未获报价 ${missing} 只 ${icon('chevron',14)}</button>`
  if($('#summary'))$('#summary').innerHTML=route==='map'?view.insightIntro(book):board.summary(book)
  $('.all-list').classList.toggle('insight-board',route==='map')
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
async function reports(){
  const result=await Promise.all([getBrief('./brief.json'),location.pathname==='/'?getBrief('/api/brief'):null])
  reportsDone=true
  brief=result.filter(Boolean).sort((a,b)=>b.date.localeCompare(a.date)||b.generatedAt.localeCompare(a.generatedAt))[0]
  if(route==='archive'){
    setStatus()
    showArchive()
  }else if(route==='report'&&study&&brief)main.innerHTML=desk.report(study,brief)
}
function adopt(next,label) {
  if(!validSnapshot(next))return false
  const delta=comparePacks(next,pack)
  if(delta>=0) {
    boardUnavailable=false
    if(delta>0){
      pack=next
      book=quoteBoard(pack)
      if(book.from>='15:00:00')closeBook=book
    }
    origin=label
    if(isBoard())renderBoard()
    else setStatus()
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
    const close=res.headers.get('x-finagent-close')
    if(/^20\d\d-\d\d-\d\d$/.test(close)&&(!publishedDate||close>publishedDate))publishedDate=close
    const source={providers:'行情快照',unchanged:'未取得更新，沿用快照',published:'收盘存档',cached:'服务端缓存',bundled:'随站快照',fallback:'更新受阻，沿用快照'}
    return adopt(await res.json(),label||source[key]||'行情快照')
  }catch{return false}
}
let refreshing=false
async function refreshBoard(){
  if(refreshing)return
  refreshing=true
  const ok=await requestPack(api+'market',31000)
  if(!ok && !await requestPack(backup+'quotes.json',6500,'备份收盘快照')){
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
window.addEventListener('hashchange',()=>navigate())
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

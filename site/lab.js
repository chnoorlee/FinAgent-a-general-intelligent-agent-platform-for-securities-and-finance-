import {esc, fmt, pct, tone, icon} from './ui.js'
import {markets, normalize} from './quotes.js'
import {star, sectionTitle} from './views.js'
import {chart} from './chart.js'

const pageSize = 50
const active = new WeakMap()
const count = n => Number.isSafeInteger(n) ? fmt(n,0) : '—'
const delta = n => `<span class="${tone(n)}">${pct(n,true)}</span>`
const bar = n => `<span aria-hidden="true" class="mini-bar"><i style="width:${Math.min(100,Math.max(0,n*100))}%"></i></span>`
const metrics = items => `<div class="metrics">${items.map(([k,v])=>`<div><span class="hint">${k}</span><b>${v}</b></div>`).join('')}</div>`
const board = symbol => symbol.startsWith('688')?'科创板':symbol.startsWith('30')?'创业板':symbol.startsWith('9')?'北交所':symbol.startsWith('6')?'沪市主板':'深市主板'

function prepare(rows,book,ranked) {
  return rows.map((s,i)=>{
    const symbol=s.id.slice(2), quote=book?.byCode.get(symbol)
    const name=s.name||quote?.name||symbol, letters=s.letters||quote?.letters||''
    // Only use identity fields from the live snapshot. Factors and prices share the study date.
    return {...s,name,symbol,rank:ranked?(s.rank??i+1):null,board:board(symbol),
      match:normalize([s.id,name,letters].join('|')).toLowerCase()}
  })
}

const byMarket = {
  all:()=>true, sh:s=>s.id.startsWith('sh'), sz:s=>s.id.startsWith('sz'), bj:s=>s.id.startsWith('bj'),
  science:s=>s.board==='科创板', growth:s=>s.board==='创业板', main:s=>s.board.endsWith('主板')
}
const compareCode = (a,b)=>a.symbol.localeCompare(b.symbol)
export function screenRows(rows,filters,fav) {
  const {query,market,scope,score,momentum,vol,dd,vr,price,reason,key,dir}=filters
  const text=normalize(query).toLowerCase()
  const selected=rows.filter(s=>{
    if(!byMarket[market](s) || !s.match.includes(text))return false
    if(scope==='missing')return !reason || s.reason===reason
    return (scope!=='star'||fav.has(s.symbol)) && s.score>=+score &&
      (momentum==='any' || (s.m20>0 && (momentum==='short'||s.m60>0))) &&
      (!vol || s.vol<=+vol) && (!dd || s.dd<=+dd) && s.vr>=+vr && (!+price || s.price<=+price)
  })
  if(key==='symbol')return selected.sort((a,b)=>dir*compareCode(a,b))
  return selected.sort((a,b)=>dir*(a[key]-b[key]) || a.rank-b.rank)
}

const fields = [['score','AI 评分'],['price','收盘价'],['change','涨跌幅'],['m20','20 日动量'],
  ['m60','60 日动量'],['vol','日波动率'],['dd','60 日最大回撤'],['vr','相对成交量']]

function table(rows,fav,state) {
  const {key,dir,page,scope}=state
  const missing=scope==='missing', risk=scope==='risk'
  if(!rows.length)return `<div class="empty">${scope==='star'&&!fav.size?'还没有自选股，点击股票旁的星号即可收藏。':'没有符合条件的股票。'}</div>`
  const start=(page-1)*pageSize, pages=Math.ceil(rows.length/pageSize)
  const sortTitle=([id,label])=>`<th scope="col" ${id===key?`aria-sort="${dir===1?'ascending':'descending'}"`:''}>
    <button data-lab-sort="${id}">${label}${id===key?(dir===1?'↑':'↓'):icon('sort',13)}</button></th>`
  return `<div class="table-wrap" tabindex="0" aria-label="股票明细，可横向滚动">
    <table class="board-table lab-table"><thead><tr><th scope="col">自选</th>${sortTitle(['symbol','名称 / 代码'])}
    ${risk?sortTitle(['weight','目标权重']):''}${missing?'<th scope="col">未评分原因</th>':fields.map(sortTitle).join('')}
    </tr></thead><tbody>${rows.slice(start,start+pageSize).map(s=>`<tr>
      <td>${star(s,fav)}</td><td><button class="name-cell" data-lookup="${esc(s.symbol)}">${esc(s.name)}<small>${esc(s.symbol)} · ${s.board}</small></button></td>
      ${risk?`<td>${pct(s.weight)}</td>`:''}
      ${missing?`<td class="lab-reason">${esc(s.reason)}</td>`:`<td><button class="lab-score" data-lookup="${esc(s.symbol)}" aria-label="${esc(s.name)}评分详情，${fmt(s.score,2)} 分，全市第 ${count(s.rank)} 名">
      <b>${fmt(s.score,2)}</b><small>全市 #${count(s.rank)}</small></button></td>
      <td>${fmt(s.price)}</td><td>${delta(s.change)}</td><td>${delta(s.m20)}</td><td>${delta(s.m60)}</td>
      <td>${pct(s.vol)}</td><td>${pct(s.dd)}</td><td>${fmt(s.vr)}×</td>`}
      </tr>`).join('')}</tbody></table></div>
    ${pages<=1?'':`<div class="pager"><span>${count(start+1)}–${count(Math.min(start+pageSize,rows.length))} / ${count(rows.length)}</span>
      <button data-lab-page="${page-1}" ${page===1?'disabled':''}>上一页</button>
      <select aria-label="跳转页码" data-lab-input="page">${Array.from({length:pages},(_,i)=>
        `<option value="${i+1}" ${i+1===page?'selected':''}>${i+1} / ${pages}</option>`).join('')}</select>
      <button data-lab-page="${page+1}" ${page===pages?'disabled':''}>下一页</button></div>`}`
}

function select(key,label,choices) {
  return `<label><span>${label}</span><select data-lab-input="${key}">${Object.entries(choices).map(([v,t])=>
    `<option value="${esc(v)}">${esc(t)}</option>`).join('')}</select></label>`
}

function controls(missing) {
  const reasons=[...new Set(missing.map(s=>s.reason))]
  return `<div class="lab-inputs">
    <label class="query">${icon('search',16)}<input aria-label="搜索股票" data-lab-input="query" type="search" maxlength="48" placeholder="股票名称、代码、拼音首字母"></label>
    ${select('market','市场',{all:'全部 A 股',...markets,main:'沪深主板',science:'科创板',growth:'创业板'})}
    ${select('scope','范围',{all:'已评分',star:'已评分自选',missing:'未评分'})}
    <button class="text-btn" data-lab-reset>重置筛选</button></div>
    <div class="lab-factors">
      ${select('score','AI 评分',{0:'不限',60:'≥ 60',80:'≥ 80',90:'≥ 90',95:'≥ 95',99:'≥ 99'})}
      ${select('momentum','区间动量',{any:'不限',short:'20 日为正',both:'20、60 日为正'})}
      ${select('vol','日波动率',{'':'不限','.01':'≤ 1%','.02':'≤ 2%','.03':'≤ 3%'})}
      ${select('dd','60 日最大回撤',{'':'不限','.05':'≤ 5%','.1':'≤ 10%','.2':'≤ 20%'})}
      ${select('vr','相对成交量',{0:'不限','1':'≥ 1 倍','1.5':'≥ 1.5 倍','2':'≥ 2 倍'})}
      ${select('price','收盘价',{0:'不限',10:'≤ 10 元',30:'≤ 30 元',50:'≤ 50 元',100:'≤ 100 元'})}
    </div><div class="lab-reasons" hidden>${select('reason','未评分原因',{'':'全部原因',...Object.fromEntries(reasons.map(r=>[r,r]))})}</div>`
}

function validationLink(study) {
  const ok=study.backtest?.oos_passes_gate
  return `<a class="link ${ok?'':'lab-warning'}" href="#test">策略样本外验证${ok?'通过':'未通过'} ${icon('arrow',14)}</a>`
}

function screener(study) {
  const {model,scores,total,date}=study
  return `<section class="card padded lab-screen">
    ${sectionTitle(icon('screen',18)+'全市场智能选股',`<span class="hint">${esc(date)} 收盘</span>`)}
    <div class="lab-coverage"><div><b>${count(scores.length)}</b> 只已评分 <span>／ 共 ${count(total)} 只</span></div>
    ${bar(scores.length/total)}<button data-lab-missing></button></div>
    ${controls(study.missing)}
    <div class="lab-method">${validationLink(study)}
    <details><summary>评分口径与训练数据</summary>
      <p class="hint">${esc(model.method)}。训练截至 ${esc(model.trainedThrough)}，共 ${count(model.samples)} 条样本。评分按当日模型信号的横截面百分位展示，范围为 0–100，分数不代表上涨概率。</p>
      <p class="hint">按基准交易日历检查最近 61 个交易日。动量为区间涨跌幅，日波动率取近 20 日收益的标准差，最大回撤取近 60 日峰谷跌幅，相对成交量为当日成交量除以前 20 个交易日均量。点击股票名称或分数查看明细。</p>
    </details></div></section>`
}

function portfolio(study,rows,top) {
  if(!rows.length)return '<section class="card padded">暂无可用研究组合。</section>'
  const groups=new Map()
  for(const s of rows)groups.set(s.board,(groups.get(s.board)||0)+s.weight)
  const sorted=[...groups.entries()].sort((a,b)=>b[1]-a[1])
  const avgVol=rows.reduce((n,s)=>n+s.vol,0)/rows.length
  const worst=rows.reduce((a,b)=>a.dd>b.dd?a:b)
  const single=rows[0].weight
  return `<section class="card padded">
    ${sectionTitle(icon('risk',18)+'研究组合 · 等权目标',validationLink(study))}
    ${metrics([['目标持股',rows.length+' 只'],['单只权重',pct(single)],['现金权重',pct(Math.max(0,1-rows.length/top))],['持股平均日波动率',pct(avgVol)]])}
    <p class="hint">${esc(study.date)} 收盘后，从 ${count(study.scores.length)} 只已评分股票中选取前 ${top} 只，按目标权重做风险分析。未执行交易，回测持仓还会受到调仓时点与交易限制的影响。</p>
    </section><div class="split">
    <section class="card padded">${sectionTitle('板块权重',`<span class="hint">共 ${groups.size} 个上市板块</span>`)}
    <div class="exposures">${sorted.map(([name,v])=>`<div><span>${name}</span>${bar(v)}<b>${pct(v)}</b></div>`).join('')}</div>
    <p class="hint">按上市板块汇总。当前未纳入行业分类与行业集中度约束。</p></section>
    <section class="card padded">${sectionTitle('集中度与回撤')}
    ${[['第一大板块',sorted[0][0],sorted[0][1]],['个股最大回撤 · 60 日',worst.name,worst.dd]].map(([k,t,v])=>
      `<div class="limit"><h3>${k}<span>${pct(v)}</span></h3><p>${esc(t)}</p><progress aria-label="${k}" max="1" value="${v}"></progress></div>`).join('')}
      <p class="hint">波动率与回撤均为成分股统计值，未估算组合层面的波动率和回撤。</p></section></div>`
}

function mountTable(root,ctx,study,fav,book) {
  const risk=ctx.route==='risk', top=study.backtest?.top_n
  if(risk&&!top) {
    root.innerHTML='<section class="card padded">当前缺少策略参数，暂停计算目标权重。</section>'
    return
  }
  const ranked=risk?prepare(study.scores.slice(0,top),book,true).map(s=>({...s,weight:1/top})):prepare(study.scores,book,true)
  const missing=prepare(study.missing,book,false)
  const defaults={query:'',market:'all',scope:risk?'risk':'all',score:'0',momentum:'any',vol:'',dd:'',vr:'0',price:'0',reason:'',key:'score',dir:-1,page:1}
  const state={...defaults}
  root.innerHTML=`${risk?portfolio(study,ranked,top):screener(study)}
    <section class="card listing">
      ${sectionTitle('<span data-lab-title></span>',`<div class="lab-steps">
        <span class="hint" role="status" data-lab-count></span>
        <button data-lab-step="-1" aria-label="前一页">${icon('chevron',15)}</button>
        <button data-lab-step="1" aria-label="后一页">${icon('chevron',15)}</button>
      </div>`)}
      <div data-lab-rows></div>
    </section>`
  const result=root.querySelector('[data-lab-rows]')
  function draw(recompute=true) {
    const excluded=state.scope==='missing'
    if(recompute) {
      ctx.rows=screenRows(excluded?missing:ranked,state,fav)
      state.page=Math.min(state.page,Math.max(1,Math.ceil(ctx.rows.length/pageSize)))
    }
    if(!risk){
      root.querySelector('.lab-factors').hidden=excluded
      root.querySelector('.lab-reasons').hidden=!excluded
      const notice=root.querySelector('[data-lab-missing]')
      notice.textContent=excluded?'返回评分列表':`查看未评分 ${count(missing.length)} 只 ›`
    }
    root.querySelector('[data-lab-title]').textContent=risk?'目标配置':excluded?'未评分明细':'AI 评分排行'
    const pages=Math.ceil(ctx.rows.length/pageSize)
    root.querySelector('[data-lab-count]').textContent=`共 ${count(ctx.rows.length)} 只`+(pages>1?` · ${state.page} / ${pages} 页`:'')
    for(const step of root.querySelectorAll('[data-lab-step]')){
      step.hidden=pages<2
      step.disabled=+step.dataset.labStep<0?state.page===1:state.page===pages
    }
    const scroll=result.firstElementChild?.scrollLeft||0
    const focused=result.contains(document.activeElement)?document.activeElement:null
    const focusSelector=focused?.dataset.labSort?`[data-lab-sort="${focused.dataset.labSort}"]`:focused?.dataset.star?`[data-star="${focused.dataset.star}"]`:null
    result.innerHTML=table(ctx.rows,fav,state)
    result.firstElementChild.scrollLeft=scroll
    if(focusSelector)result.querySelector(focusSelector)?.focus({preventScroll:true})
  }
  function go(page) {
    state.page=page
    draw(false)
    result.querySelector('.table-wrap')?.focus({preventScroll:true})
    result.parentElement.scrollIntoView({block:'start'})
  }
  function scope(value){
    state.scope=value
    state.page=1
    state.key=value==='missing'?'symbol':'score'
    state.dir=value==='missing'?1:-1
  }
  function sync(){
    for(const el of root.querySelectorAll('.lab-screen [data-lab-input]'))el.value=state[el.dataset.labInput]
  }
  root.addEventListener('input',e=>{
    const name=e.target.dataset.labInput
    if(!name)return
    if(name==='page')return go(+e.target.value)
    state.page=1
    if(name==='scope')scope(e.target.value)
    else state[name]=e.target.value
    draw()
  })
  root.addEventListener('click',e=>{
    const b=e.target.closest('button')?.dataset
    if(!b)return
    if(b.labStep)return go(state.page+Number(b.labStep))
    if(b.labPage)return go(+b.labPage)
    if(b.labSort) {
      state.dir=b.labSort===state.key?-state.dir:b.labSort==='symbol'?1:-1
      state.key=b.labSort
      state.page=1
    } else if('labReset' in b || 'labMissing' in b) {
      const jump='labMissing' in b && state.scope!=='missing'
      Object.assign(state,defaults)
      if(jump)scope('missing')
      sync()
    } else return
    draw()
  })
  draw()
  ctx.favorites=()=>draw()
}

export function periodData(b,oos) {
  const stats=oos?b.out_of_sample:b.full
  // Both series include the close immediately before the first return.
  const start=b.dates.length-stats.days-1
  const rebase=a=>a.slice(start).map(x=>x/a[start])
  return {stats,dates:b.dates.slice(start),values:rebase(b.strategy),compare:rebase(b.benchmark)}
}

function gates(b) {
  const out=b.out_of_sample
  const checks=[['持有天数',out.days+' ≥ 120',out.days>=120],
    ['夏普比率',fmt(out.sharpe)+' ≥ 0.80',out.sharpe>=.8],
    ['最大回撤',pct(out.max_drawdown)+' ≤ 20%',out.max_drawdown<=.2],
    ['期间收益',pct(out.total_return)+' > 0%',out.total_return>0]]
  return `<section class="card padded">
    ${sectionTitle('样本外验证',`<span class="badge ${b.oos_passes_gate?'':'lab-warning'}">${b.oos_passes_gate?'通过':'未通过'}</span>`)}
    <div class="gates">${checks.map(([k,v,ok])=>`<div>${icon(ok?'check':'info',15)}${k}<b>${v}</b><span class="${ok?'':'lab-warning'}">${ok?'通过':'未通过'}</span></div>`).join('')}</div>
    <p class="hint">样本外验证仅使用最后 ${out.days} 个持有日。历史回测不代表未来收益。</p></section>`
}

function universeAudit(study) {
  const b=study.backtest
  if(!Array.isArray(b.symbols)||!study.byCode)return ''
  const stocks=b.symbols.map(code=>study.byCode.get(code)).filter(Boolean)
  if(stocks.length!==b.universe)return ''
  const holdings=Array.isArray(b.holdings)?b.holdings.filter(s=>typeof s?.id==='string'&&Number.isFinite(s.weight)):[]
  const counts=Object.entries(markets).map(([k,name])=>name+' '+count(stocks.filter(s=>s.id.startsWith(k)).length)+' 只')
  return `<div class="lab-audit"><h3>回测股票池核验</h3>
    <p class="hint">${counts.join('　')}。统计曾在调仓决策日符合条件的股票，入池不代表实际持有。</p>
    <label class="query">${icon('search',16)}<input type="search" maxlength="48" data-lab-audit aria-label="核验回测股票池" placeholder="输入名称、代码或拼音首字母核验"></label>
    <div data-lab-audit-result role="status"></div>
    ${holdings.length?`<details><summary>回测期末持仓 · ${holdings.length} 只${Number.isFinite(b.cash)?' · 现金 '+pct(b.cash):''}</summary>
      <div class="lab-chips">${holdings.map(h=>{
        const s=study.byCode.get(h.id.slice(2))
        if(!s)return ''
        return `<button data-lookup="${esc(s.symbol)}">${esc(s.name)} · ${pct(h.weight)}${h.stale?'（沿用前收）':''}</button>`
      }).join('')}</div></details>`:''}</div>`
}

function mountTest(root,ctx,study) {
  const b=study.backtest
  if(!b){
    root.innerHTML='<section class="card padded">当前历史数据不足，暂无可验证的策略净值。</section>'
    return
  }
  root.innerHTML=`<section class="card padded backtest">
      ${sectionTitle('AI 选股回测',`<div class="switch" role="group" aria-label="回测区间"><button data-lab-period="full">全样本</button><button data-lab-period="oos">样本外</button></div>`)}
      <div data-lab-stats aria-live="polite"></div>
      <div class="legend"><span>策略净值</span><span>沪深 300</span></div>
      <div class="plot"></div></section>
    ${gates(b)}
    <section class="card padded">${sectionTitle('回测范围与交易规则','<a class="link" href="#risk">研究组合</a>')}
      ${metrics([['曾符合条件',count(b.universe)+' 只'],['目标持股',b.top_n+' 只'],['调仓次数',count(b.rebalances)],['单边成本',fmt(b.cost_bps/100,2)+'%']])}
      <p class="hint">全样本每次决策有 ${count(b.minEligible)}–${count(b.maxEligible)} 只股票符合条件。</p>
      <p class="hint">跳过买入 ${count(b.skippedBuys)} 次 · 卖出受限 ${count(b.blockedSells)} 次 · 期末缺少当日报价 ${count(b.stalePositions)} 只</p>
      ${universeAudit(study)}
      ${b.assumptions.map(t=>`<p class="hint">${esc(t)}</p>`).join('')}</section>`
  const audit=root.querySelector('[data-lab-audit]')
  if(audit){
    const codes=new Set(b.symbols)
    const out=root.querySelector('[data-lab-audit-result]')
    audit.addEventListener('input',()=>{
      const text=normalize(audit.value).toLowerCase()
      if(!text){out.replaceChildren();return}
      const matches=[...study.byCode.values()].filter(s=>[s.name,s.id,s.letters].some(v=>v.toLowerCase().includes(text)))
      out.innerHTML=`<p class="hint">${matches.length?'匹配 '+count(matches.length)+' 只'+(matches.length>10?'，显示前 10 只，请细化关键词。':''):'当前目录未找到匹配股票。'}</p>
        <div class="lab-chips">${matches.slice(0,10).map(s=>`<button data-lookup="${esc(s.symbol)}">${esc(s.name)} ${esc(s.symbol)} · ${codes.has(s.symbol)?'曾入池':'未入池'}</button>`).join('')}</div>`
    })
  }
  const plot=root.querySelector('.plot')
  const redraw=()=>chart(plot,{...ctx.period,label:'策略净值',second:'沪深 300',digits:3})
  function setPeriod(oos) {
    ctx.period=periodData(b,oos)
    const {dates,stats,compare}=ctx.period
    root.querySelector('[data-lab-stats]').innerHTML=`
      <p class="hint">${esc(dates[0])} 至 ${esc(dates.at(-1))} · ${stats.days} 个持有日 · 期初净值归一为 1</p>
      ${metrics([['策略收益',delta(stats.total_return)],['沪深 300 收益',delta(compare.at(-1)-1)],['最大回撤',pct(stats.max_drawdown)],['夏普比率',fmt(stats.sharpe)]])}`
    for(const el of root.querySelectorAll('[data-lab-period]'))el.setAttribute('aria-pressed',String((el.dataset.labPeriod==='oos')===oos))
    redraw()
  }
  root.addEventListener('click',e=>{
    const period=e.target.closest('[data-lab-period]')?.dataset.labPeriod
    if(period)setPeriod(period==='oos')
  })
  setPeriod(false)
  ctx.observer=new ResizeObserver(redraw)
  ctx.observer.observe(plot)
}

export function mountLab(main,route,study,fav,book) {
  const ctx={route,rows:[]}
  const root=document.createElement('div')
  root.className='lab'
  main.replaceChildren(root)
  if(route==='test')mountTest(root,ctx,study)
  else mountTable(root,ctx,study,fav,book)
  if(ctx.favorites)main.addEventListener('labfavorites',ctx.favorites)
  active.set(main,ctx)
  return ()=>{
    ctx.observer?.disconnect()
    if(ctx.favorites)main.removeEventListener('labfavorites',ctx.favorites)
    if(active.get(main)===ctx)active.delete(main)
    root.remove()
  }
}

function csvCell(v) {
  if(typeof v==='number')return String(v)
  const text=String(v??'')
  const prefix=/^\s*[=+@-]/.test(text)?"'":''
  return '"'+prefix+text.replaceAll('"','""')+'"'
}
function csv(data,percentColumns=[]) {
  // Only validated numbers in designated columns bypass the untrusted text path.
  return data.map(row=>row.map((v,i)=>Number.isFinite(v)&&percentColumns.includes(i)
    ?(v*100).toFixed(2)+'%':csvCell(v)).join(',')).join('\r\n')
}

export function labCSV(main,study,route) {
  const ctx=active.get(main)
  if(ctx?.route!==route)return ''
  if(route==='test'){
    if(!ctx.period)return ''
    const {dates,values,compare}=ctx.period
    return csv([['日期','策略净值','沪深300净值'],...dates.map((d,i)=>[d,values[i],compare[i]])])
  }
  return stockCSV(ctx.rows,study.date,route==='risk')
}

export function stockCSV(rows,date,risk=false) {
  if(!rows.length)return ''
  const identity=s=>[date,s.id.toUpperCase(),s.name,s.board]
  const first=['收盘日期','代码','名称','板块']
  if(rows[0].reason)return csv([[...first,'未评分原因'],...rows.map(s=>[...identity(s),s.reason])])
  const header=[...first,'来源','市场排名']
  const columns=risk?[...fields,['weight','目标权重']]:fields
  const rates=['change','m20','m60','vol','dd','weight']
  const percentColumns=columns.flatMap(([k],i)=>rates.includes(k)?[header.length+i]:[])
  return csv([[...header,...columns.map(([,t])=>t)],
    ...rows.map(s=>[...identity(s),s.source,s.rank,...columns.map(([k])=>s[k])])],percentColumns)
}

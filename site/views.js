import {universe} from './market.js'
import {matchesBrief, matchesStock} from './brief.js'
import {icon, fmt, signed, pct, esc, tone, ribbon} from './ui.js'
import {spark, movingAverage} from './chart.js'

export const routes = {
  market:'全市场', desk:'AI 深度评分', map:'深度解读', screen:'智能选股', star:'我的自选',
  risk:'组合风控', test:'策略回测', report:'研究日报', archive:'历史解读'
}
export function insightIntro(book){
  return `<section class="card insight-intro" aria-label="解读说明">
    <div><h2>${icon('ai',21)}DeepSeek 个股解读 <span class="badge">沪深京目录 · ${fmt(book.total,0)} 只</span></h2>
      <p>点选股票，综合收盘行情、最新新闻、公告、财报和资金流向。每项资料均可查来源和时间，搜索和浏览不调用模型。</p></div>
    <a class="link" href="#archive">${icon('clock',16)}历史解读 ${icon('chevron',14)}</a>
  </section>`
}
export const star = (s,fav) => `<button class="icon-only star" data-star="${s.symbol}" aria-pressed="${fav.has(s.symbol)}" aria-label="${fav.has(s.symbol)?'移出':'加入'}自选 ${esc(s.name)}">${icon('star')}</button>`
const tag = s => `<span class="rating grade-${s.rating}">${s.rating}</span>`
const changeText = n => `<span class="${tone(n)}">${pct(n,true)}</span>`
const arrow = `${icon('arrow',16)}`
const panelLink = (hash,label) => `<a class="link" href="#${hash}">${label}${arrow}</a>`
export const sectionTitle = (label,end='') => `<div class="panel-title"><h2>${label}</h2>${end}</div>`
function stamp(iso) {
  return new Date(iso).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})
}
function unavailable(data) {
  const b=data.brief
  if(!b)return '暂无通过校验的模型解读。'
  if(b.date!==data.completed_date)return `已发布的解读截至 ${esc(b.date)}，与本期交易日不一致，暂不展示。`
  return '当前样本或指标与模型输入不一致，暂不展示本期解读。'
}
function assessmentLine(data,stock) {
  const b=data.brief
  return matchesStock(b,data,stock)?esc(b.stocks[stock.id]):unavailable(data)
}
const archiveLink='<button class="link" data-action="archive">查看收盘存档</button>'
const coveredStocks=data=>data.stocks.filter(s=>matchesStock(data.brief,data,s))
function coverageNote(data,count) {
  return count ? `研究池或指标有变化，暂不展示整体解读。本期日报收录了 ${count} 只指标一致的个股解读。` : unavailable(data)
}
export function tape(data) {
  return `<section class="tape indices" aria-label="指数日线，红涨绿跌">
    ${data.indices.map(({name,values,change:delta},index)=>`<button class="card quote" data-index="${index}">
      <span class="q-title">${esc(name)}${icon('chevron',14)}</span>
      <b>${fmt(values.at(-1))}</b>
      <span class="delta ${tone(delta)}"><strong>${pct(delta,true)}</strong>${signed(values.at(-1)-values.at(-1)/(1+delta))}</span>
      ${spark(values)}
    </button>`).join('')}</section>`
}
export function statusBar(data) {
  const gap=Math.floor((Date.now()-Date.parse(data.date+'T15:00:00+08:00'))/86400000)
  const note=gap>=3?'数据可能滞后 · ':data.partial?'盘中日线未收盘 · ':''
  const total=data.stocks.length
  const up=data.stocks.filter(s=>s.change>0).length
  const down=data.stocks.filter(s=>s.change<0).length
  return `<div class="market-line market-status"><div>
    <span class="source">${icon('wave',17)}${note}${[...new Set(data.stocks.map(s=>s.source))].map(esc).join(' / ')} · 前复权</span>
    <span>研究池 ${data.stocks.length} 只 · 评分截至 ${data.completed_date}</span>
    ${data.failed.length?`<button class="text-btn" data-action="help">未纳入 ${data.failed.length} 项</button>`:''}
    </div>
    <div class="day-breadth" aria-label="研究池当日涨跌分布">
      <span>研究池日涨跌</span><span class="rise">涨 ${up}</span>
      <span class="distribution" aria-hidden="true"><i style="width:${100*up/total}%"></i><i style="width:${100*down/total}%"></i></span>
      <span class="fall">跌 ${down}</span><span>平 ${total-up-down}</span>
    </div></div>`
}
// Only use the numerical evidence sent to the model. No quote or score is reconstructed.
export function archivedRows(b,q='',key='code') {
  const rows=Object.entries(b.stocks).map(([id,text])=>{
    const entry=universe.find(u=>u.id===id)
    return {id,text,name:entry?.shortName||id,industry:entry?.industry||'',facts:b.facts[id]}
  })
  const query=q.trim().toUpperCase()
  return rows.filter(r=>[r.name,r.industry,r.id].some(s=>s.toUpperCase().includes(query)))
    .sort((a,b)=>key==='code' ? a.id.localeCompare(b.id) : b.facts[key]-a.facts[key]||a.id.localeCompare(b.id))
}
export function archiveTable(rows) {
  if(!rows.length)return '<div class="empty">没有匹配的个股解读，请更换代码、名称或行业。</div>'
  return `<div class="table-wrap" tabindex="0" aria-label="收盘指标与解读，可横向滚动"><table class="archive-table">
    <thead><tr><th>股票 · 查行情</th><th>AI 解读</th><th>20 日涨跌</th><th>60 日涨跌</th><th>20 日波动率</th><th>250 日最大回撤</th><th>成交量 / 前 20 日均量</th></tr></thead>
    <tbody>${rows.map(({id,text,name,industry,facts:[m,q,v,d,vol]})=>
      `<tr><td><button class="name-cell" data-lookup="${esc(id.slice(2))}" aria-label="查询${esc(name)}最新行情">${esc(name)}<small>${esc(id.toUpperCase())} · ${esc(industry)}</small></button></td>
      <td>${esc(text)}</td><td>${changeText(m/10000)}</td><td>${changeText(q/10000)}</td><td>${pct(v/10000)}</td><td>${pct(d/10000)}</td><td>${fmt(vol/100)} 倍</td></tr>`
    ).join('')}</tbody></table></div>`
}
export function archiveText(b) {
  return ['# FinAgent 收盘研究存档 · '+b.date,
    `AI 生成于北京时间 ${stamp(b.generatedAt)} · ${b.model} · 历史指标，未与当前行情同步。仅供研究，不构成投资建议。`,
    '## 研究池概览',b.summary,'## 风险观察',b.risk,'## 个股解读',
    ...archivedRows(b).map(({id,name,text,facts:[m,q,v,d,vol]})=>
      `### ${name} · ${id.toUpperCase()}\n\n${text}\n\n20 日涨跌 ${pct(m/10000,true)}，60 日涨跌 ${pct(q/10000,true)}，20 日波动率 ${pct(v/10000)}，250 日最大回撤 ${pct(d/10000)}，成交量为前 20 日均量的 ${fmt(vol/100)} 倍。`)
  ].join('\n\n')
}
export function archiveHelp() {
  return '<p>需要至少 24 只股票与有效基准指数的同期日线才能展示研究工作台。行情源暂时无法访问或数据不完整时，可通过搜索单独查询六位代码，也可稍后重试。</p><p>收盘存档记录生成 DeepSeek 解读时使用的指标。涨跌和最大回撤基于前复权收盘价，波动率为最近 20 个交易日收益率的日标准差，成交量与此前 20 日均量比较。页面展示的统计基于这些四舍五入后的指标。</p><p>行情来自腾讯财经或东方财富。历史存档的 AI 仅接收匿名量价指标，可能出错。历史研究仅供参考，未经授权请勿转载行情。</p>'
}
const heatRows=(b,key)=>archivedRows(b,'',String(key))

// Colors convey direction and magnitude of the rounded return, never a rating.
export function heatmap(b,key=0) {
  const rows=heatRows(b,key)
  const up=rows.filter(r=>r.facts[key]>0).length
  const down=rows.filter(r=>r.facts[key]<0).length
  const period=key===0?20:60
  return `<div class="panel-title"><h2>${icon('heatmap')}研究池热力图</h2>
    <div class="switch" aria-label="热力图区间">${[20,60].map((n,i)=>
      `<button data-heat="${i}" aria-pressed="${i===key}">${n} 日</button>`).join('')}</div></div>
    <div class="breadth"><span class="rise">上涨 ${up}</span>
      <span class="distribution" aria-hidden="true"><i style="width:${up/rows.length*100}%"></i><i style="width:${down/rows.length*100}%"></i></span>
      <span class="fall">下跌 ${down}</span></div>
    <div class="tiles">${rows.map(({id,name,facts})=>{
      const val=facts[key]/10000
      const strength=Math.round(Math.min(1,Math.abs(val)/.15)*35+9)
      return `<button class="tile ${tone(val)}" data-note="${id}" style="--heat:${strength}%" title="${esc(name)} · ${id.toUpperCase()} · 查看收盘解读">
        <span>${esc(name)}</span><b>${pct(val,true)}</b></button>`
    }).join('')}</div>
    <div class="heat-foot"><span>${b.date} · 近 ${period} 个交易日涨跌</span><span>平盘 ${rows.length-up-down} 只</span></div>`
}

export function stockNote(b,id) {
  const row=archivedRows(b).find(s=>s.id===id)
  if(!row)return ''
  const [m,q,v,d,vol]=row.facts
  return `<p class="subtitle">${esc(row.name)} · ${id.toUpperCase()} · ${esc(row.industry)}</p>
    <div class="opinion"><strong>${icon('ai')}DeepSeek 解读 · AI 生成</strong><p>${esc(row.text)}</p></div>
    <section class="evidence"><h3>收盘指标 · ${b.date}</h3>
      <dl>${[['20 日涨跌',changeText(m/10000)],['60 日涨跌',changeText(q/10000)],['20 日波动率',pct(v/10000)],['250 日最大回撤',pct(d/10000)],['相对成交量',fmt(vol/100)+' 倍']].map(([k,v])=>`<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
      <p class="hint">历史存档，数据截至 ${b.date} 收盘。</p></section>
      <button class="soft" data-lookup="${id.slice(2)}">查询个股行情 ${arrow}</button>`
}

export function archive(b) {
  const rows=archivedRows(b)
  const count=(key,threshold)=>rows.filter(r=>r.facts[key]>threshold).length
  const breadth=[['近 20 日上涨',count(0,0)],['近 60 日上涨',count(1,0)],['成交高于均量',count(4,100)],['最大回撤超 20%',count(3,2000)]]
  return `<article class="archive">
    <div class="tape">${breadth.map(([label,n])=>`<div class="card kpi">
      <div>${label}<b>${n} <small>/ ${rows.length} 只</small></b></div>
      <div class="ring" aria-hidden="true">
        <svg viewBox="0 0 64 64" fill="none" stroke-width="4.5">
          <circle cx="32" cy="32" r="28" stroke="var(--track)"/>
          <circle cx="32" cy="32" r="28" stroke="currentColor" transform="rotate(-90 32 32)" pathLength="100" stroke-dasharray="${100*n/rows.length} 100"/>
        </svg>${Math.round(n*100/rows.length)}%
      </div>
    </div>`).join('')}</div>
    <div class="split closing">
      <section class="card padded heatmap">${heatmap(b)}</section>
      <section class="card padded commentary">
        <div class="panel-title"><h2>${icon('ai',20)}DeepSeek 收盘解读</h2><span class="badge">AI 生成</span></div>
        <div class="artwork">${ribbon()}</div>
        <div class="archive-copy"><h3>研究池概览</h3><p>${esc(b.summary)}</p>
          <h3>风险观察</h3><p>${esc(b.risk)}</p></div>
        <small>历史指标 · ${b.date} 收盘<br>生成于北京时间 ${stamp(b.generatedAt)}</small>
      </section>
    </div>
    <section class="card listing">
      <div class="panel-title"><h2>${icon('layers')}个股解读 <span data-archive-count class="badge">${rows.length}</span></h2>
        <div class="filters">
          <label>${icon('search',16)}<input type="search" placeholder="代码、名称或行业" aria-label="筛选收盘解读" data-archive-query></label>
          <select aria-label="收盘解读排序" data-archive-order>
            <option value="code">按代码排列</option><option value="0">20 日涨幅从高到低</option><option value="1">60 日涨幅从高到低</option>
            <option value="2">波动率从高到低</option><option value="3">回撤从高到低</option><option value="4">相对成交量从高到低</option>
          </select>
        </div>
      </div>
      <div data-archive-table>${archiveTable(rows)}</div>
    </section>
    </article>`
}
export function modelPanel(data) {
  const b=data.brief, ok=matchesBrief(b,data)
  const count=coveredStocks(data).length
  return `<section class="card insight"><div class="digest-icon">${icon('ai',22)}</div><div>
    <h2>DeepSeek 收盘解读 ${count?`<span class="badge">${count} 只已核对</span>`:''}</h2>
    <p>${ok?esc(b.summary):coverageNote(data,count)}</p>
    ${ok?`<small>AI 生成 · ${b.date} 收盘数据 · ${b.model} · 北京时间 ${stamp(b.generatedAt)}</small>`:''}
    </div><div class="insight-actions">${!ok&&b?archiveLink:''}${panelLink('report','完整日报')}</div>
  </section>`
}

export const periods = {20:'1个月',60:'3个月',120:'6个月',250:'1年'}
export const periodOptions = range => `<div class="switch" aria-label="走势区间">${Object.entries(periods).map(([v,t])=>`<button data-range="${v}" aria-pressed="${Number(v)===range}" title="${v} 个交易日">${t}</button>`).join('')}</div>`
export function quotePanel(s,fav,range,expanded=false,candles=false,averages=true) {
  const legend=[5,20].map(days=>{
    const value=s.sessionMA?s.sessionMA.find(m=>m.period===days).points.at(-1):movingAverage(s.close,days).at(-1)
    return `<span>MA${days} <b>${value===null?'—':fmt(value)}</b></span>`
  }).join('')
  const close=s.close.at(-1), delta=s.change
  return `<section class="card chart-panel">
    <div class="stock-top">
      <button class="stock-name" data-action="search">${esc(s.name)}${icon('down',17)}</button>
      <span class="code">${s.id.slice(0,2).toUpperCase()} ${s.symbol}</span><span class="badge">${esc(s.industry||'沪深 A 股')}</span>${s.industry?star(s,fav):''}
      <div class="chart-tools">
        <div class="switch chart-type" aria-label="图表类型">
          <button data-chart="line" aria-label="价格走势" title="价格走势" aria-pressed="${!candles}">${icon('trend',16)}</button>
          <button data-chart="candle" aria-label="日 K 线" title="日 K 线" aria-pressed="${candles}">${icon('market',17)}</button>
        </div>
        ${expanded?'':`<button class="icon-only" data-action="expand" aria-label="放大行情图">${icon('expand',17)}</button>`}
      </div>
    </div>
    <div class="price-row">
      <div class="price"><b>${fmt(close)}</b><span class="${tone(delta)}">${signed(close-close/(1+delta))} &nbsp;${pct(delta,true)}</span></div>
      ${periodOptions(range)}
    </div>
    <div class="indicators">
      <button data-action="averages" aria-pressed="${averages}" aria-label="显示 5 日与 20 日均线">${icon('technical',14)}均线</button>
      <div class="averages" ${averages?'':'hidden'}>${legend}</div>
    </div>
    <div class="plot"></div>
    <div class="chart-stats">
      <span>${s.close.length<=range?`实际 ${s.close.length} 根日线`:"区间涨跌"} ${s.close.length>1?changeText(close/(s.close.at(-range-1)??s.close[0])-1):"—"}</span>
      <span>${s.partial?'区间高点':'最高收盘'} <strong>${fmt(Math.max(...s.close.slice(-range-1)))}</strong></span>
      <span>${s.partial?'区间低点':'最低收盘'} <strong>${fmt(Math.min(...s.close.slice(-range-1)))}</strong></span>
      <span>成交量 <strong>${fmt(s.volume.at(-1)/10000)} 万股</strong></span>
    </div>
    <small class="basis">${esc(s.source)} · ${esc(s.asOf)} · ${s.adjusted===false?'不复权日线':'前复权日线'}${s.partial?' · 盘中，可能延迟':''} · 元</small>
  </section>`
}
export function dial(score) {
  const ticks=Array.from({length:51},(_,i)=>{
    const color=i<=score/2?'var(--plot)':'var(--track)'
    return `<path d="M60 4v${i%5?7:10}" transform="rotate(${-130+i*5.2} 60 60)" stroke="${color}" stroke-width="2.6"/>`
  })
  return `<div class="dial"><svg viewBox="0 0 120 101" fill="none" aria-hidden="true">${ticks.join('')}
    <circle cx="60" cy="60" r="40" stroke="var(--track)" stroke-width="1.5" pathLength="360" stroke-dasharray="260 360" transform="rotate(140 60 60)"/>
    <circle cx="60" cy="20" r="3" transform="rotate(${-130+score*2.6} 60 60)" fill="var(--plot)"/>
    </svg><b>${fmt(score,1)}</b><small>相对评分</small></div>`
}
export function assessment(s,data) {
  const rank=1+data.stocks.filter(r=>r.final_score>s.final_score).length
  return `<section class="card assessment">
    ${sectionTitle(icon('scan',20)+'量价研究','<button class="plain-icon" data-action="help" aria-label="评分说明">'+icon('info',16)+'</button>')}
    <div class="grade">
      ${dial(s.final_score*100)}
      <div><h3>${tag(s)} 量价分档</h3><p>研究池排名 <b>${rank} / ${data.stocks.length}</b></p><p>${s.weight?'研究权重 <b>'+pct(s.weight)+'</b>':'未纳入研究组合'}</p></div>
    </div>
    <div class="signals">${[
      ['technical','20 日动量',s.mom_20d],['market','60 日动量',s.mom_60d],['wave','20 日波动率',s.vol_20d]
    ].map(([key,label,n])=>`<button data-action="evidence"><span class="box">${icon(key,16)}</span>
      <span>${label}</span><b class="${key==='wave'?'':tone(n)}">${pct(n,key!=='wave')}</b>${icon('chevron',15)}
    </button>`).join('')}</div>
    <div class="opinion"><strong>${icon('ai',16)} DeepSeek · AI 解读</strong><p>${assessmentLine(data,s)}</p></div>
    <button class="soft" data-action="evidence">查看计算依据 ${arrow}</button>
  </section>`
}

export function evidence(s,data) {
  const rows=[['20 日涨跌',pct(s.mom_20d,true)],['60 日涨跌',pct(s.mom_60d,true)],
    ['20 日波动率（日频）',pct(s.vol_20d)],['250 日最大回撤',pct(s.max_drawdown_250d)],
    ['RSI（14）',fmt(s.rsi_14)],['当日成交量 / 前 20 日均量',fmt(s.volume_ratio)+' 倍']]
  return `<p class="subtitle">${esc(s.name)} · ${s.id.toUpperCase()} · ${data.completed_date}</p>
    <div class="callout"><strong>${s.rating} 档 · 量价相对评分 ${fmt(s.final_score*100)} / 100</strong>
    <p>在同日有效研究池中，20 日与 60 日涨幅的百分位分别占 45% 和 35%，低波动因子占 20%。同值取平均名次。评分不表示上涨概率。</p></div>
    <section class="evidence"><h3>行情依据 · ${esc(s.source)}</h3><dl>${rows.map(([k,v])=>`<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    <code>${esc(s.decision_id)}</code></section>
    <section class="evidence"><h3>DeepSeek 解读 · AI 生成</h3><p>${assessmentLine(data,s)}</p>
    <p class="hint">历史解读仅依据当时的量价指标。<a class="link" href="#map">查看最新个股资料与解读</a></p></section>`
}

export const matching = (stocks,q) => stocks.filter(s=>[s.name,s.symbol,s.industry].some(t=>t.includes(q.trim())))
export function filtered(stocks, filters, fav) {
  const {q,industry,rating,pool,key,dir}=filters
  const rows = matching(stocks,q).filter(s => (!industry||industry===s.industry) && (!rating||s.rating===rating)
    && (pool==='star'?fav.has(s.symbol):pool==='portfolio'?s.weight>0:true))
  const value=s=>key==='change'?s.change:key==='price'?s.close.at(-1):s[key]
  if(key) rows.sort((a,b)=>dir*(value(a)-value(b)))
  return rows
}
export function controls(data,f,route) {
  const select=(key,label,items)=>`<select data-filter="${key}" aria-label="${label}"><option value="">${label}</option>${items.map(([v,name])=>`<option value="${esc(v)}" ${v===f[key]?'selected':''}>${esc(name)}</option>`).join('')}</select>`
  return `<div class="filters">
    <label>${icon('search',16)}<input type="search" placeholder="代码、名称或行业" aria-label="筛选标的" data-filter="q" value="${esc(f.q)}"></label>
    ${select('industry','全部行业',[...new Set(data.stocks.map(s=>s.industry))].map(n=>[n,n]))}
    ${select('rating','全部评级',[...new Set(data.stocks.map(s=>s.rating))].map(n=>[n,n+' 级']))}
    ${route==='screen'?select('pool','全部标的',[['portfolio','研究组合'],['star','我的自选']]):''}
    <button data-action="reset" class="text-btn">重置</button>
  </div>`
}
export function table(rows,fav,f,active='',compact=false) {
  if(!rows.length) return `<div class="empty">暂无匹配标的。可调整筛选条件或在智能选股中点星号加入自选。${panelLink('screen','智能选股')}</div>`
  const columns=[['','标的名称'],['','行业'],['price','最新价'],['change','日涨跌幅'],['','近 20 日走势'],['mom_20d','20 日动量'],['final_score','相对评分'],['','评级'],['weight','组合权重']]
  return `<div class="table-wrap" tabindex="0" aria-label="标的列表，可横向滚动"><table>
    <thead><tr><th aria-label="自选"></th>${columns.map(([key,label])=>`<th ${key&&key===f.key?`aria-sort="${f.dir===1?'ascending':'descending'}"`:''}>${key?`<button data-sort="${key}">${label}${key===f.key?(f.dir===1?'↑':'↓'):icon('sort',13)}</button>`:label}</th>`).join('')}<th></th></tr></thead>
    <tbody>${rows.slice(0,compact?6:rows.length).map(s=>`<tr data-stock="${s.symbol}" class="${active===s.symbol?'highlight':''}">
      <td>${star(s,fav)}</td>
      <td><button class="name-cell" data-stock="${s.symbol}">${esc(s.name)}<small>${s.symbol}</small></button></td>
      <td>${esc(s.industry)}</td><td>${fmt(s.close.at(-1))}</td><td>${changeText(s.change)}</td>
      <td>${spark(s.close,21)}</td><td>${changeText(s.mom_20d)}</td>
      <td><span class="mini-bar"><i style="width:${s.final_score*100}%"></i></span>${fmt(s.final_score*100,1)}</td>
      <td>${tag(s)}</td><td>${s.weight?pct(s.weight):'—'}</td><td>${icon('chevron',15)}</td>
    </tr>`).join('')}</tbody></table></div>`
}
function metrics(items) {
  return `<div class="metrics">${items.map(([k,v])=>`<div><span class="hint">${k}</span><b>${v}</b></div>`).join('')}</div>`
}
export function risk(data) {
  const holdings=data.stocks.filter(s=>s.weight>0)
  const groups=new Map()
  for(const s of holdings)groups.set(s.industry,(groups.get(s.industry)||0)+s.weight)
  const sectors=[...groups.entries()].sort((a,b)=>b[1]-a[1])
  const limit=data.limits.industry
  const maximum=Math.max(0,...holdings.map(s=>s.weight))
  const checks=[['单只标的',maximum,data.limits.symbol],['行业合计',sectors[0]?.[1]??0,limit]]
  return `<section class="card padded">
    ${sectionTitle('研究组合 · 目标权重',panelLink('report','查看日报'))}
    ${metrics([['标的数量',holdings.length],['覆盖行业',groups.size],['现金权重',pct(data.cash)],['规则否决',data.vetoes.length]])}
  </section><div class="split">
    <section class="card padded">${sectionTitle('行业权重','<span class="hint">上限 '+pct(limit)+'</span>')}
      <div class="exposures">${sectors.map(([name,w])=>`<div><span>${esc(name)}</span><span class="mini-bar"><i style="width:${Math.min(100,w*100/limit)}%"></i></span><b>${pct(w)}</b></div>`).join('')}</div>
    </section>
    <section class="card padded">${sectionTitle('风险限额')}
      ${checks.map(([k,v,l])=>`<div class="limit"><h3>${k} <span class="${v>l+1e-8?'rise':''}">${v>l+1e-8?'超限':v>=l-1e-8?'已达上限':'限额内'}</span></h3>
        <p>最大权重 ${pct(v)}　上限 ${pct(l)}</p><progress max="${l}" value="${v}"></progress></div>`).join('')}
      <p class="hint">展示以 ${data.completed_date} 收盘后的相对评分从高到低选取至多 20 只。每只 5%，单行业上限 20%，剩余为现金。仅作风险情景分析，无实际持仓。</p>
    </section>
  </div>
  <section class="card listing">${sectionTitle('目标配置')}<div id="rows"></div></section>`
}

export function backtest(b, oos) {
  if(!b)return '<section class="card padded">当期完整历史行情不足，无法进行同口径回测。</section>'
  const stats=oos?b.out_of_sample:b.full
  const start=oos?b.dates.length-stats.days:1
  const bench=b.benchmark.at(-1)/b.benchmark[Math.max(0,start-1)]-1
  const checks=[['样本天数',b.out_of_sample.days+' / 120',b.out_of_sample.days>=120],
    ['夏普比率',fmt(b.out_of_sample.sharpe)+' ≥ 0.80',b.out_of_sample.sharpe>=.8],
    ['最大回撤',pct(b.out_of_sample.max_drawdown)+' ≤ 20%',b.out_of_sample.max_drawdown<=.2],
    ['期间收益',pct(b.out_of_sample.total_return)+' > 0%',b.out_of_sample.total_return>0]]
  return `<section class="card padded backtest">
    ${sectionTitle('动量策略回测',`<div class="switch"><button data-period="full" aria-pressed="${!oos}">全样本</button><button data-period="oos" aria-pressed="${oos}">样本外</button></div>`)}
    <p class="hint">${b.dates[start]} 至 ${b.dates.at(-1)} · ${stats.days} 个持有日</p>
    ${metrics([['策略收益',changeText(stats.total_return)],['等权基准',changeText(bench)],['最大回撤',pct(stats.max_drawdown)],['夏普比率',fmt(stats.sharpe)]])}
    <div class="legend"><span>策略净值</span><span>基准净值</span></div>
    <div class="plot"></div></section>
    <section class="card padded">
      ${sectionTitle('样本外验证',`<span class="badge">${b.oos_passes_gate?'通过':'未通过'}</span>`)}
      <div class="gates">${checks.map(([k,v,ok])=>`<div>${icon(ok?'check':'info')}${k}<b>${v}</b><span>${ok?'通过':'未通过'}</span></div>`).join('')}</div>
      ${b.assumptions.map(t=>`<p class="hint">${esc(t)}</p>`).join('')}
    <details><summary>回测样本（${b.universe} 只）</summary><p>${b.symbols.join('、')}</p></details></section>`
}

export function reportText(data) {
  const {stocks,brief:b,backtest,completed_date:date}=data
  const held=stocks.filter(s=>s.weight)
  const covered=coveredStocks(data)
  const avg=stocks.reduce((sum,s)=>sum+s.mom_20d,0)/stocks.length
  const up=stocks.filter(s=>s.mom_20d>0).length
  const lines=[
    '# FinAgent 研究日报 · '+date,
    '> 沪深 A 股 · 量价研究 · 不构成投资建议',
    '## 研究池概览',
    `截至 ${date} 收盘，${stocks.length} 只有效样本中，${up} 只近 20 日上涨。近 20 日涨跌幅算术平均为 ${pct(avg,true)}。结果仅覆盖本期研究池。`,
    '## DeepSeek 解读 · AI 生成',
    ...(matchesBrief(b,data)?[b.summary,'风险观察 · '+b.risk]:[coverageNote(data,covered.length)]),
    '## 研究组合',
    `按相对评分和集中度限制纳入 ${held.length} 只。单只上限 ${pct(data.limits.symbol)}，行业上限 ${pct(data.limits.industry)}，现金权重 ${pct(data.cash)}。以下为研究配置，无真实交易。`,
    ['| 标的 | 行业 | 分档 | 评分 | 20 日涨跌 | 权重 | 研究编号 |','|---|---|---|---:|---:|---:|---|',
    ...held.map(s=>`| ${s.name} ${s.symbol} | ${s.industry} | ${s.rating} | ${fmt(s.final_score*100)} | ${pct(s.mom_20d,true)} | ${pct(s.weight)} | ${s.decision_id} |`)].join('\n'),
    '## 独立动量策略验证',
    backtest?`样本外 ${backtest.out_of_sample.days} 个持有日，验证${backtest.oos_passes_gate?'通过':'未通过'}。历史表现与上述配置分开计算，固定股票池存在幸存者偏差。`:'本期完整数据不足，未进行回测。',
    ...(covered.length?[
      '## 个股解读 · '+covered.length+' 只',
      `${b.model} · AI 生成于北京时间 ${stamp(b.generatedAt)} · 仅列出收盘日和全部输入指标均匹配的股票`,
      ...covered.map(s=>`${s.name}（${s.symbol}）　${b.stocks[s.id]}`)
    ]:[]),
    '## 数据口径',
    `${[...new Set(stocks.map(s=>s.source))].join(' / ')}前复权日线。以 20 日涨幅、60 日涨幅和低波动因子的相对排名按 45%、35%、20% 加权。模型仅解释已有指标，未加入财报、舆情或预测。`
  ]
  return lines.join('\n\n')
}
export function report(data) {
  const lines=reportText(data).split('\n\n')
  return `<article class="card padded report">
    ${lines.map(line=>{
      if(line.startsWith('## DeepSeek') && data.brief && !matchesBrief(data.brief,data))return `<h3>${esc(line.slice(3))}</h3>${archiveLink}`
      if(line.startsWith('## '))return `<h3>${esc(line.slice(3))}</h3>`
      if(line.startsWith('# '))return sectionTitle(esc(line.slice(2)),panelLink('risk','查看风控'))
      if(line.startsWith('|'))return `<div class="table-wrap" tabindex="0"><table>${line.split('\n').filter((_,i)=>i!==1).map((row,i)=>{
        const cell=i?'td':'th'
        return '<tr>'+row.split('|').slice(1,-1).map(v=>`<${cell}>${esc(v)}</${cell}>`).join('')+'</tr>'
      }).join('')}</table></div>`
      return `<p>${esc(line.replace(/^> /,''))}</p>`
    }).join('')}
  </article>`
}
export function help(data) {
  return `<p class="subtitle">行情日 ${data.date} · 最近纳入研究的收盘日 ${data.completed_date}</p>
    <h3>行情与时效</h3><p>浏览器直接访问腾讯财经，失败时尝试东方财富。每次打开或点击刷新获取最新可用日线，盘中数据可能延迟。股票使用前复权价格，成交量折算为股。日涨跌以行情源提供的昨收参考价计算，其他区间按前复权收盘价计算。红涨绿跌。</p>
    <h3>覆盖范围</h3><p>固定观察 30 只沪深 A 股和 4 个市场指数。上方搜索可按完整六位代码查阅研究池外的沪深 A 股。评分使用最近 251 个收盘日与指数对齐、每日有成交的样本。有效股票不足 24 只时暂停评分，回测也需至少 24 只全期对齐的股票。指数或个股数据缺失时剔除该项。</p>
    ${data.failed.length?`<p>本次缺失或未通过校验的代码为 ${data.failed.map(esc).join('、')}。</p>`:''}
    <h3>量价评分与模型</h3><p>评分依据同一研究池的动量和波动率排名。80、60 和 40 分分别为 A、B 和 C 档下限，其余为 D 档。DeepSeek 在服务端基于收盘后的指标生成解读，日期及指标核对通过后才会展示。历史存档只含量价分析。<a class="link" href="#map">个股解读</a>可核对新闻、公告、财报与资金流向。</p>
    <h3>数据与隐私</h3><p>只读研究工具。行情方会收到查询代码。自选和主题仅保存在本浏览器，未发送给模型。无券商账户连接，不提供下单功能。请遵循数据源使用条款，未经许可请勿转载行情。</p>
    <a class="link" href="https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/blob/main/site/research.js" target="_blank" rel="noopener noreferrer">查看计算方法 ${icon('out',16)}</a>`
}

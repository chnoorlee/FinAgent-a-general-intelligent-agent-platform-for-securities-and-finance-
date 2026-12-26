import {icon, fmt, pct, esc, tone} from './ui.js'
import {star} from './views.js'
import {markets, normalize} from './quotes.js'

const groups={all:'全部 A 股',sh:'沪市',sz:'深市',bj:'北交所',growth:'创业板',science:'科创板'}
const states={listed:'有行情记录',up:'上涨',flat:'平盘',down:'下跌',zero:'无成交',missing:'未获报价'}
const columns={symbol:'股票 / 代码',price:'最新价',change:'涨跌幅',amount:'成交额',lots:'成交量（手）',open:'今开',high:'最高',low:'最低',previous:'昨收',time:'数据时间'}
const pageSize=50
const amountLabel=n=>n>=1e8?fmt(n/1e8)+' 亿':fmt(n/1e4)+' 万'
const changeText=s=>s.change==null?'—':pct(s.change,true)
export const boardFilters=()=>({q:'',group:'all',state:'listed',sort:'amount',dir:-1,page:1})
export const boardName=s=>s.time?(s.price?'':'无成交'):'未获报价'

export function matches(rows,query) {
  const q=normalize(query).toLowerCase()
  return q?rows.filter(s=>s.match.includes(q)):rows
}

export function selectRows(book,f,fav,stars) {
  const rows=matches(book.rows,f.q).filter(s=>{
    if(stars&&!fav.has(s.symbol))return false
    if(!(f.group==='all'||s.exchange===f.group||(f.group==='science'&&s.board==='科创板')||
      (f.group==='growth'&&s.board==='创业板')))return false
    switch(f.state) {
      case 'up':return s.change>0
      case 'down':return s.change<0
      case 'flat':return s.change===0
      case 'zero':return s.time&&!s.price
      case 'missing':return !s.time
      default:return !!s.time || stars || !!f.q.trim()
    }
  })
  return rows.sort((a,b)=>{
    const x=a[f.sort],y=b[f.sort]
    if(x==null||y==null)return Number(x==null)-Number(y==null)||a.symbol.localeCompare(b.symbol)
    return (x>y?1:x<y?-1:0)*f.dir||a.symbol.localeCompare(b.symbol)
  })
}

function breakdown(book) {
  const buckets=[0,0,0,0,0,0,0]
  const labels=['≤−7%','−7~−3','−3~0','平盘','0~3','3~7','≥7%']
  for(const {change} of book.rows) {
    if(change==null)continue
    const n=Math.round(change*1e4)
    buckets[n<=-700?0:n<=-300?1:change<0?2:!change?3:n<300?4:n<700?5:6]++
  }
  return `<div class="histogram">${buckets.map((n,i)=>`<div class="${tone(i-3)}">
    <b>${fmt(n,0)}</b><i style="height:${n?Math.max(2,43*n/Math.max(...buckets)):0}px"></i><small>${labels[i]}</small></div>`).join('')}</div>`
}

export function summary(book) {
  const exchanges=Object.keys(markets).map(key=>{
    const stocks=book.rows.filter(s=>s.time&&s.exchange===key)
    return {key,count:stocks.length,amount:stocks.reduce((n,s)=>n+(s.amount||0),0)}
  })
  const total=book.rows.filter(s=>s.time).length
  return `<section class="market-summary" aria-label="沪深京市场统计">
    <div class="card"><h2>${icon('layers',17)}沪深京 A 股</h2>
      <div class="big-count">${fmt(total,0)} <small>只</small></div>
      <div class="exchanges">${exchanges.map(x=>`<button data-group="${x.key}">${markets[x.key]} <b>${fmt(x.count,0)}</b></button>`).join('')}</div>
      <div class="hint">${fmt(book.quoted,0)} 只有成交 · ${total-book.quoted} 只无成交</div></div>
    <div class="card"><div class="breadth-title"><h2>涨跌分布</h2><div><b class="rise">涨 ${fmt(book.up,0)}</b>
      <span>平 ${book.flat}</span><b class="fall">跌 ${fmt(book.down,0)}</b></div></div>${breakdown(book)}</div>
    <div class="card"><h2>${icon('market',17)}成交金额</h2><div class="big-count">${fmt(book.amount/1e8)} <small>亿元</small></div>
      <div class="amounts">${exchanges.map(x=>`<i style="width:${100*x.amount/book.amount}%"></i>`).join('')}</div>
      <div class="amount-key">${exchanges.map(x=>`<span>${markets[x.key]} ${fmt(x.amount/1e8,0)} 亿</span>`).join('')}</div></div>
  </section>`
}

export function boardShell(f,stars) {
  return `<div id="quote-status" class="market-line" role="status"></div>${stars?'':'<div id="summary"></div>'}
    <section class="card listing all-list" aria-label="${stars?'自选':'全市场'}行情">
      <div class="board-commands">
        <div class="venues">${Object.entries(groups).map(([key,name])=>`<button data-group="${key}" aria-pressed="${f.group===key}">${name}</button>`).join('')}</div>
        <div class="board-inputs">
          <label class="query">${icon('search',16)}<input type="search" id="board-query" aria-label="搜索全市场" placeholder="名称 / 代码 / 拼音首字母" value="${esc(f.q)}"></label>
          <select id="board-state" aria-label="选择涨跌状态">${Object.entries(states).map(([k,label])=>`<option value="${k}" ${k===f.state?'selected':''}>${k==='listed'?(stars?'全部自选':'全部状态'):label}</option>`).join('')}</select>
        </div>
      </div>
      <div id="board-rows"></div>
    </section>`
}

export function boardTable(rows,f,fav,stars) {
  const pages=Math.max(1,Math.ceil(rows.length/pageSize))
  f.page=Math.max(1,Math.min(pages,f.page))
  const part=rows.slice((f.page-1)*pageSize,f.page*pageSize)
  const pager=`<div class="pager"><span aria-live="polite">共 ${fmt(rows.length,0)} 只</span>
    <button data-page="${f.page-1}" aria-label="上一页" ${f.page===1?'disabled':''}>上一页</button>
    <select aria-label="跳至第几页" data-page-select>${Array.from({length:pages},(_,i)=>`<option value="${i+1}" ${i+1===f.page?'selected':''}>${i+1} / ${pages}</option>`).join('')}</select>
    <button data-page="${f.page+1}" aria-label="下一页" ${f.page===pages?'disabled':''}>下一页</button></div>`
  if(!rows.length)return `<div class="empty">${stars&&!fav.size?'点击股票旁的星标，将它加入自选。':'暂无匹配项，换个关键词或筛选条件试试。'} <a class="link" href="#market">查看全市场</a></div>`
  const headers=Object.entries(columns).map(([key,label])=>{
    const active=f.sort===key
    return `<th ${active?'aria-sort="'+(f.dir===1?'ascending':'descending')+'"':''}><button data-order="${key}">${label}${active?(f.dir===1?'↑':'↓'):icon('sort',12)}</button></th>`
  }).join('')
  return pager+`<div class="table-wrap" tabindex="0" aria-label="股票行情表，可横向滚动"><table class="board-table">
    <thead><tr><th>自选</th>${headers}</tr></thead>
    <tbody>${part.map(s=>`<tr><td>${star(s,fav)}</td>
      <td><button class="name-cell" data-lookup="${s.symbol}">${esc(s.name)}<small>${s.id.toUpperCase()} · ${s.board}</small></button></td>
      <td class="${tone(s.change)}"><b>${s.price?fmt(s.price):boardName(s)}</b></td>
      <td class="${tone(s.change)}"><b>${changeText(s)}</b></td>
      <td>${s.price?amountLabel(s.amount):'—'}</td><td>${s.price?fmt(s.lots,Number.isInteger(s.lots)?0:2):'—'}</td>
      ${[s.open,s.high,s.low,s.previous].map(n=>`<td>${n?fmt(n):'—'}</td>`).join('')}
      <td>${s.time||'—'}<small>${s.source||''}</small></td></tr>`).join('')}</tbody></table></div>`+pager
}

export function detail(book,s,fav,scored) {
  return `<div class="price">${star(s,fav)}<b>${s.price?fmt(s.price):boardName(s)}</b>
      <span class="${tone(s.change)}">${changeText(s)}</span><span class="hint">${s.board}</span></div>
    <p class="hint">${s.time?`${s.source} · 快照 ${book.date} ${s.time}（北京时间）`:'本期无有效报价，可能尚未上市或数据缺失。'}</p>
    ${s.price?`<div class="snapshot-fields">${[['今开',fmt(s.open)],['最高',fmt(s.high)],['最低',fmt(s.low)],['昨收',fmt(s.previous)],['成交额',amountLabel(s.amount)],['成交量',fmt(s.lots,Number.isInteger(s.lots)?0:2)+' 手']].map(([label,v])=>`<div>${label}<b>${v}</b></div>`).join('')}</div>`:''}
    ${scored?`<button class="link" data-stock="${s.symbol}">查看深度研究 ${icon('arrow',15)}</button>`:''}`
}

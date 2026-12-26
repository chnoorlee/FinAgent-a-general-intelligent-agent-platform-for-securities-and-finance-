import {icon, fmt, signed, pct, esc, change, tone} from './ui.js'
import {spark} from './chart.js'

export const routes = {
  desk:'投研工作台', screen:'智能选股', star:'我的自选',
  risk:'组合风控', test:'策略回测', report:'研究日报'
}
export const signalNames = {technical:'技术面',fundamental:'基本面',sentiment:'舆情面'}
export const star = (s,fav) => `<button class="icon-only star" data-star="${s.symbol}" aria-pressed="${fav.has(s.symbol)}" aria-label="${fav.has(s.symbol)?'移出':'加入'}自选 ${s.name}">${icon('star')}</button>`
const tag = s => `<span class="rating grade-${s.rating}">${s.rating}</span>`
const changeText = n => `<span class="${tone(n)}">${pct(n,true)}</span>`
const arrow = `${icon('arrow',16)}`
const panelLink = (hash,label) => `<a class="link" href="#${hash}">${label}${arrow}</a>`
export const sectionTitle = (label,end='') => `<div class="panel-title"><h2>${label}</h2>${end}</div>`
export function tape(data) {
  return `<section class="tape" aria-label="模拟等权指数，红涨绿跌">
  ${['样本等权','医药生物','银行','电子'].map(name => {
    const index = data.indices.findIndex(item=>item.name===name)
    const {values} = data.indices[index]
    const delta = change(values)
    return `<button class="card quote" data-index="${index}">
      <span class="q-title">${name}${icon('chevron',14)}</span>
      <b>${fmt(values.at(-1))}</b>
      <span class="delta ${tone(delta)}"><span>${signed(values.at(-1)-values.at(-2))}</span>${pct(delta,true)}</span>
      ${spark(values)}
    </button>`
  }).join('')}</section>`
}

export const periods = {20:'1个月',60:'3个月',120:'6个月',250:'1年'}
export const periodOptions = range => `<div class="switch" aria-label="走势区间">${Object.entries(periods).map(([v,t])=>`<button data-range="${v}" aria-pressed="${Number(v)===range}" title="${v} 个模拟交易日">${t}</button>`).join('')}</div>`
export function quotePanel(s, fav, range, expanded=false) {
  const close=s.close.at(-1), delta=change(s.close)
  return `<section class="card chart-panel">
    <div class="stock-top">
      <button class="stock-name" data-action="search">${s.name}${icon('down',17)}</button>
      <span class="code">${s.symbol}</span><span class="badge">${s.industry}</span>${star(s,fav)}
      ${expanded?'':`<button class="icon-only" data-action="expand" aria-label="放大行情图">${icon('expand',17)}</button>`}
    </div>
    <div class="price-row">
      <div class="price"><b>${fmt(close)}</b><span class="${tone(delta)}">${signed(close-s.close.at(-2))} &nbsp;${pct(delta,true)}</span></div>
      ${periodOptions(range)}
    </div>
    <div class="plot"></div>
    <div class="chart-stats">
      <span>区间涨跌 ${changeText(close/s.close.at(-range-1)-1)}</span>
      <span>区间最高 <strong>${fmt(Math.max(...s.close.slice(-range-1)))}</strong></span>
      <span>区间最低 <strong>${fmt(Math.min(...s.close.slice(-range-1)))}</strong></span>
      <span>成交量 <strong>${fmt(s.volume.at(-1)/10000)} 万股</strong></span>
    </div>
  </section>`
}
const signals = s => Object.keys(signalNames).map(k=>s.signals.find(i=>i.signal_type===k))
const signalSummary = sig => {
  const e=sig.evidence
  switch(sig.signal_type) {
    case 'fundamental':return `营收增长 ${pct(e.rev_growth,true)}`
    case 'technical':return `RSI (14)  ${fmt(e.rsi_14)}`
    case 'sentiment':return `${e.news_count} 条相关事件`
  }
}
export function assessment(s) {
  const score=s.final_score*100
  return `<section class="card assessment">
    ${sectionTitle(icon('ai',21)+'多智能体研判','<button class="plain-icon" data-action="help" aria-label="评分说明">'+icon('info',16)+'</button>')}
    <div class="grade">
      <div class="ring">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <defs><linearGradient id="accent" x1="0" y1="1" x2="1" y2="0"><stop stop-color="#44bcfd"/><stop offset="1" stop-color="#3455ed"/></linearGradient></defs>
          <circle cx="50" cy="50" r="44" stroke="var(--track)"/>
          <circle cx="50" cy="50" r="44" stroke="url(#accent)" pathLength="100" stroke-dasharray="${score} 100" transform="rotate(-90 50 50)"/>
        </svg><b>${fmt(score,1)}</b><small>综合评分</small>
      </div>
      <div><h3>${tag(s)} ${s.rating} 级标的</h3><p>${s.weight?'组合权重 '+pct(s.weight):'未纳入模拟组合'}</p></div>
    </div>
    <div class="signals">${signals(s).map(sig=>`<button data-evidence="${sig.signal_type}">
      <span class="box ${sig.signal_type}">${icon(sig.signal_type,17)}</span><strong>${signalNames[sig.signal_type]}</strong>
      <span class="hint">${signalSummary(sig)}</span><b class="${tone(sig.score)}">${signed(sig.score)}</b>${icon('chevron',15)}
    </button>`).join('')}</div>
    <button class="soft" data-action="evidence">查看决策依据 ${arrow}</button>
  </section>`
}

const triggers = {none:'无触发',macd_golden_cross:'MACD 金叉',rsi_rebound:'RSI 回升',volume_breakout_20d:'放量突破',bollinger_breakout:'突破布林带上轨',bullish_candlestick:'看涨 K 线',double_bottom:'双底',flag:'旗形'}
export function evidence(s, data) {
  return `<p class="subtitle">${s.name} · ${s.symbol} · ${data.date} · 合成数据</p>
    <div class="callout"><strong>${s.rating} 级 · 综合评分 ${fmt(s.final_score*100)} / 100</strong>
      <p>先按置信度加权计算信号均值，再用（均值 + 1）× 50 转为百分制。评分不代表上涨概率。</p>
      <p>主要风险 · ${esc(s.key_risk)}　${s.weight?'目标权重 '+pct(s.weight):'未入选组合'}</p>
    </div>
    ${signals(s).map(sig=>{
      const e=sig.evidence
      const items = {
        technical:()=>[['MACD',fmt(e.macd,4)],['信号线',fmt(e.macd_signal,4)],['RSI (14)',fmt(e.rsi_14)],['触发条件',e.triggers.split(',').map(t=>triggers[t]||t).join('、')]],
        fundamental:()=>[['净资产收益率',pct(e.roe)],['营收增长率',pct(e.rev_growth,true)],['资产负债率',pct(e.debt_ratio)],['经营现金流 / 净利润',fmt(e.ocf_to_profit)]],
        sentiment:()=>[['事件数量',e.news_count],['重大负面事件',e.major_negative==='true'?'有':'无'],['事件编号',e.event_ids.replaceAll(',', '，')]]
      }[sig.signal_type]()
      return `<section id="signal-${sig.signal_type}" class="evidence"><h3>${signalNames[sig.signal_type]} · ${signed(sig.score)}<span>置信度 ${fmt(sig.confidence*100,0)}%</span></h3>
        <dl>${items.map(([k,v])=>`<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
        <code>${esc(sig.signal_id)}</code></section>`
    }).join('')}
    <section class="evidence"><h3>历史风险指标</h3>
      <dl>
        <div><dt>近 20 日波动率（日频）</dt><dd>${pct(s.vol_20d)}</dd></div>
        <div><dt>近 250 日最大回撤</dt><dd>${pct(s.max_drawdown_250d)}</dd></div>
        <div><dt>近 250 日贝塔（相对样本等权）</dt><dd>${fmt(s.beta_250d)}</dd></div>
      </dl>
    </section>
    <p class="hint">合成财报按季末后 90 天估算可见日。信号来自演示规则引擎。</p>
    <code>${data.trace} / ${s.decision_id}</code>`
}

export const matching = (stocks,q) => stocks.filter(s=>[s.name,s.symbol,s.industry].some(t=>t.includes(q.trim())))
export function filtered(stocks, filters, fav) {
  const {q,industry,rating,pool,key,dir}=filters
  const rows = matching(stocks,q).filter(s => (!industry||industry===s.industry) && (!rating||s.rating===rating)
    && (pool==='star'?fav.has(s.symbol):pool==='portfolio'?s.weight>0:true))
  const value=s=>key==='change'?change(s.close):key==='price'?s.close.at(-1):s[key]
  if(key) rows.sort((a,b)=>dir*(value(a)-value(b)))
  return rows
}
export function controls(data,f,route) {
  const select=(key,label,items)=>`<select data-filter="${key}" aria-label="${label}"><option value="">${label}</option>${items.map(([v,name])=>`<option value="${v}" ${v===f[key]?'selected':''}>${name}</option>`).join('')}</select>`
  return `<div class="filters">
    <label>${icon('search',16)}<input type="search" placeholder="代码、名称或行业" aria-label="筛选标的" data-filter="q" value="${esc(f.q)}"></label>
    ${select('industry','全部行业',[...new Set(data.stocks.map(s=>s.industry))].map(n=>[n,n]))}
    ${select('rating','全部评级',[...new Set(data.stocks.map(s=>s.rating))].map(n=>[n,n+' 级']))}
    ${route==='screen'?select('pool','全部标的',[['portfolio','组合持仓'],['star','我的自选']]):''}
    <button data-action="reset" class="text-btn">重置</button>
  </div>`
}
export function table(rows,fav,f,active='',compact=false) {
  if(!rows.length) return `<div class="empty">暂无匹配标的。可调整筛选条件或在智能选股中点星号加入自选。${panelLink('screen','智能选股')}</div>`
  const columns=[['','标的名称'],['','行业'],['price','收盘价'],['change','日涨跌幅'],['','近 20 日走势'],['mom_20d','20 日涨跌'],['final_score','综合评分'],['','评级'],['weight','组合权重']]
  return `<div class="table-wrap" tabindex="0" aria-label="标的列表，可横向滚动"><table>
    <thead><tr><th aria-label="自选"></th>${columns.map(([key,label])=>`<th ${key&&key===f.key?`aria-sort="${f.dir===1?'ascending':'descending'}"`:''}>${key?`<button data-sort="${key}">${label}${key===f.key?(f.dir===1?'↑':'↓'):icon('sort',13)}</button>`:label}</th>`).join('')}<th></th></tr></thead>
    <tbody>${rows.slice(0,compact?6:rows.length).map(s=>`<tr data-stock="${s.symbol}" class="${active===s.symbol?'highlight':''}">
      <td>${star(s,fav)}</td>
      <td><button class="name-cell" data-stock="${s.symbol}">${s.name}<small>${s.symbol}</small></button></td>
      <td>${s.industry}</td><td>${fmt(s.close.at(-1))}</td><td>${changeText(change(s.close))}</td>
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
    ${sectionTitle('模拟组合概况',panelLink('report','查看日报'))}
    ${metrics([['持仓数量',holdings.length],['覆盖行业',groups.size],['现金权重',pct(data.cash)],['规则否决',data.vetoes.length]])}
  </section><div class="split">
    <section class="card padded">${sectionTitle('行业权重','<span class="hint">上限 '+pct(limit)+'</span>')}
      <div class="exposures">${sectors.map(([name,w])=>`<div><span>${name}</span><span class="mini-bar"><i style="width:${Math.min(100,w*100/limit)}%"></i></span><b>${pct(w)}</b></div>`).join('')}</div>
    </section>
    <section class="card padded">${sectionTitle('风险限额')}
      ${checks.map(([k,v,l])=>`<div class="limit"><h3>${k} <span class="${v>l+1e-8?'rise':''}">${v>l+1e-8?'超限':v>=l-1e-8?'已达上限':'限额内'}</span></h3>
        <p>最大权重 ${pct(v)}　上限 ${pct(l)}</p><progress max="${l}" value="${v}"></progress></div>`).join('')}
      <p class="hint">展示日频风控引擎分配的目标权重。权重触及上限时，该标的或行业没有剩余配置空间。</p>
    </section>
  </div>
  <section class="card listing">${sectionTitle('持仓明细')}<div id="rows"></div></section>`
}

export function backtest(b, oos) {
  const stats=oos?b.out_of_sample:b.full
  const start=oos?b.dates.length-stats.days:0
  const bench=b.benchmark.at(-1)/b.benchmark[Math.max(0,start-1)]-1
  const checks=[['样本天数',b.out_of_sample.days+' / 120',b.out_of_sample.days>=120],
    ['夏普比率',fmt(b.out_of_sample.sharpe)+' ≥ 0.80',b.out_of_sample.sharpe>=.8],
    ['最大回撤',pct(b.out_of_sample.max_drawdown)+' ≤ 20%',b.out_of_sample.max_drawdown<=.2],
    ['期间收益',pct(b.out_of_sample.total_return)+' > 0%',b.out_of_sample.total_return>0]]
  return `<section class="card padded backtest">
    ${sectionTitle('动量策略回测',`<div class="switch"><button data-period="full" aria-pressed="${!oos}">全样本</button><button data-period="oos" aria-pressed="${oos}">样本外</button></div>`)}
    <p class="hint">${b.dates[start]} 至 ${b.dates.at(-1)} · ${stats.days} 个模拟交易日</p>
    ${metrics([['策略收益',changeText(stats.total_return)],['等权基准',changeText(bench)],['最大回撤',pct(stats.max_drawdown)],['夏普比率',fmt(stats.sharpe)]])}
    <div class="legend"><span>策略净值</span><span>基准净值</span></div>
    <div class="plot"></div></section>
    <section class="card padded">
      ${sectionTitle('样本外验证',`<span class="badge">${b.oos_passes_gate?'通过':'未通过'}</span>`)}
      <div class="gates">${checks.map(([k,v,ok])=>`<div>${icon(ok?'check':'info')}${k}<b>${v}</b><span>${ok?'通过':'未通过'}</span></div>`).join('')}</div>
      <p class="hint">前 70% 为样本内区间，其余为样本外区间。样本外曲线包含首日前的净值基点。此处单独测试周频动量策略，与工作台当日的多智能体组合无业绩对应关系。</p>
      <p class="hint">周一按近 60 个交易日涨幅选前 20 只，下一交易日收盘切换等权组合。期间按固定权重计算收益，仅在目标变化时按换手额计入 15 个基点交易成本和 10 个基点滑点。基准为全样本每日等权。合成数据不代表实际收益。</p>
    </section>`
}
export function reportText(data) {
  const m=data.macro, b=data.backtest
  const regime={range:'震荡',risk_on:'偏强',risk_off:'偏弱'}
  const {candidate,watch,selected,debate,portfolio}=data.stages
  const lines=[
    '# FinAgent 投研日报 · '+data.date,
    '> 合成数据 · 规则引擎演示 · 无交易连接 · 不构成投资建议',
    '## 市场概览',
    `${data.universe} 只样本的 20 日平均涨幅为 ${pct(m.temperature,true)}，市场状态为${regime[m.market_regime]}。按行业平均涨幅排名，前五为${m.industry_top5.join('、')}。`,
    '## 选股过程',
    `基础过滤后剩余 ${candidate} 只，财务初筛后 ${watch} 只，技术与舆情筛选后 ${selected} 只，进入综合研判 ${debate} 只，其中 A 级 ${data.stocks.filter(s=>s.rating==='A').length} 只。`,
    '## 模拟组合',
    `入选 ${portfolio} 只，规则否决 ${data.vetoes.length} 只。单只上限 ${pct(data.limits.symbol)}，行业上限 ${pct(data.limits.industry)}，现金权重 ${pct(data.cash)}。`,
    ['| 标的 | 行业 | 评级 | 评分 | 20 日涨跌 | 权重 | 决策编号 |','|---|---|---|---:|---:|---:|---|',
    ...data.stocks.filter(s=>s.weight).map(s=>`| ${s.name} ${s.symbol} | ${s.industry} | ${s.rating} | ${fmt(s.final_score*100)} | ${pct(s.mom_20d,true)} | ${pct(s.weight)} | ${s.decision_id} |`)].join('\n'),
    '## 独立动量策略验证',
    `样本外 ${b.out_of_sample.days} 个模拟交易日，最低要求 120 天，验证${b.oos_passes_gate?'通过':'未通过'}。该策略与上述持仓分开计算。`,
    '## 数据口径',
    `评分为信号置信度加权后转换的百分制分值。合成财报的可见日期按季末后 90 天估算。追踪编号 ${data.trace}。`
  ]
  return lines.join('\n\n')
}
export function report(data) {
  const lines=reportText(data).split('\n\n')
  return `<article class="card padded report">
    ${lines.map(line=>{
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
  return `<p class="subtitle">快照日期 · ${data.date}</p>
    <h3>合成行情</h3><p>全部价格、行业、代码和事件均由 FinAgent 演示程序生成。相同代码与真实公司无关。日期按工作日排列，未排除交易所假期。红色表示上涨，绿色表示下跌。</p>
    <h3>市场与个股</h3><p>样本等权指数及各行业指数以首日 1,000 点为基准，逐日复合样本的等权收益。卡片显示单日变化及近 32 日走势。个股折线为模拟收盘价（元），区间按 20、60、120 或 250 个交易日计算。</p>
    <h3>智能体与评分</h3><p>演示采用本地规则生成技术、基本面、舆情信号，没有在线大模型服务。点击信号可查看证据和置信度。评分用于比较信号强度，不是收益预测。组合与策略回测独立计算。</p>
    <h3>数据与隐私</h3><p>自选和主题保存在本浏览器。本站无账户、无下单接口，不读取本机数据库。请勿将演示结果用于投资决策。</p>
    <a class="link" href="https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/blob/main/scripts/export_pages.py" target="_blank" rel="noopener noreferrer">查看快照生成代码 ${icon('out',16)}</a>`
}

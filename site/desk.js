import {icon,fmt,signed,pct,esc} from './ui.js'
import {dial,sectionTitle} from './views.js'

const screen='<a class="link" href="#screen">智能选股 '+icon('arrow',15)+'</a>'
const reasons=s=>s?.reason||'本期研究目录未收录'
const values=s=>[pct(s.m20,true),pct(s.m60,true),pct(s.vol),pct(s.dd),fmt(s.vr)+' 倍']
const ranked=s=>s?.rank>0

export function summary(study,code){
  const s=study.byCode.get(code)
  return `<div class="model-jump">
    <div><strong>AI 评分 · ${study.date}</strong>
    ${ranked(s)?`<b data-score="${s.score}">${fmt(s.score,1)} 分</b>第 ${s.rank} / ${study.scores.length} 名`:reasons(s)}</div>
    <button class="link" data-stock="${code}">${ranked(s)?'查看评分依据':'查看详情'} ${icon('arrow',15)}</button></div>`
}

export function assessment(study,code) {
  const s=study.byCode.get(code)
  const head=sectionTitle(icon('scan',20)+'模型评分',screen)
  if(!ranked(s))return `<section class="card assessment">${head}<p class="subtitle">${esc(s?.name||code)} · ${study.date}</p>
    <h3>本期未评分</h3><p class="subtitle">${reasons(s)}。缺失数据不按零分处理。</p>
    <button class="soft" data-action="search">切换股票</button></section>`
  const first=s.contributions.reduce((best,n,i,a)=>Math.abs(n)>Math.abs(a[best])?i:best,0)
  return `<section class="card assessment">${head}
    <div class="grade" data-score="${s.score}">${dial(s.score)}
      <div><h3>${esc(s.name)}</h3><p>全市场排名 <b>${s.rank} / ${study.scores.length}</b></p><p>${study.date} 收盘</p></div>
    </div>
    <div class="signals">${values(s).map((v,i)=>`<button data-action="evidence"><span class="box">${icon(['technical','market','wave','trend','layers'][i],16)}</span>
      <span>${esc(study.model.features[i])}</span><b>${v}</b>${icon('chevron',15)}</button>`).join('')}</div>
    <div class="opinion"><strong>${icon('ai',16)} 信号拆解</strong>
      <p>${esc(study.model.features[first])} 的绝对贡献最大，方向为${s.contributions[first]>0?'正':s.contributions[first]<0?'负':'中性'}。分数表示同日相对排名，不代表上涨概率。</p></div>
    <button class="soft" data-action="evidence">查看五项贡献与训练依据 ${icon('arrow',15)}</button>
  </section>`
}

export function evidence(study,code){
  const s=study.byCode.get(code),m=study.model
  return `<section class="evidence"><h3>${esc(s.name)} · ${study.date} · ${esc(s.source)}</h3>
    <p>各指标按同日排名转换到 −1 至 1，乘以训练得到的系数。下列贡献相加得到模型信号，再按同日信号排名映射到 0 至 100 分。</p>
    <dl>${values(s).map((v,i)=>`<div><dt>${esc(m.features[i])} · ${v}</dt><dd>${signed(s.contributions[i],5)}</dd></div>`).join('')}</dl>
    <p>量比使用当日成交量与此前 20 日均量。波动率取最近 20 个日收益的标准差。回撤按 60 日区间内从前高回落的最大幅度计算。</p>
    <p>${esc(m.method)} · ${fmt(m.samples,0)} 条训练记录 · 已兑现收益截至 ${m.trainedThrough}。模型学习下一交易日收盘起 5 个交易日的收益排名。</p></section>`
}

function observations(study){
  const {date,total,scores,missing,counts,model,backtest:b}=study
  const count=k=>scores.filter(s=>s[k]>0).length
  const gaps=new Map()
  for(const s of missing)gaps.set(s.reason,(gaps.get(s.reason)||0)+1)
  return [
    ['覆盖范围',`${date} 收盘目录 ${total} 只，已评分 ${scores.length} 只，其中沪市 ${counts.sh} 只、深市 ${counts.sz} 只、北交所 ${counts.bj} 只。${missing.length?'未评分 '+missing.length+' 只。'+[...gaps].map(([k,n])=>k+' '+n+' 只').join('，')+'。':''}`],
    ['市场广度',`在已评分的股票中，近 20 日上涨 ${count('m20')} 只，占 ${pct(count('m20')/scores.length)}。近 60 日上涨 ${count('m60')} 只，成交量超过前 20 日均量的有 ${scores.filter(s=>s.vr>1).length} 只。`],
    ['研究方法',`${model.method}，共 ${fmt(model.samples,0)} 条训练记录。评分是量价信号的相对排名，不代表上涨概率。${b.universe} 只股票曾进入回测候选池。`],
    ['风险提示',b.assumptions.at(-1)]
  ]
}
export function report(study,brief){
  return `<article class="card padded report study-report">
    ${sectionTitle('沪深京收盘研究 · '+study.date,screen)}
    ${observations(study).map(([k,v])=>`<h3>${k}</h3><p>${esc(v)}</p>`).join('')}
    <div class="model-jump"><strong>本期相对评分前五</strong>${study.scores.slice(0,5).map(s=>`<button class="link" data-stock="${s.symbol}">${esc(s.name)} · ${fmt(s.score,1)}</button>`).join('')}</div>
    <h3>DeepSeek 个股深度解读</h3>
    <p>选择沪深京 A 股，按需查看已核验收盘数据的量价表现和风险。<a class="link" href="#map">选择股票 ${icon('arrow',15)}</a></p>
    ${brief?`<h3>DeepSeek 历史解读 · ${brief.date} · ${Object.keys(brief.stocks).length} 只</h3>
      ${brief.date===study.date?`<p>${esc(brief.summary)}</p><p>${esc(brief.risk)}</p>`:'<p>存档与本期评分日期不同，单独展示。</p>'}
      <a class="link" href="#archive">查看历史解读 ${icon('arrow',15)}</a>`:''}
    </article>`
}
export function reportText(study,brief){
  const lines=observations(study)
  lines.push(['本期相对评分前五',study.scores.slice(0,5).map(s=>s.name+' '+s.symbol+' · '+fmt(s.score,1)).join('，')])
  if(brief?.date===study.date)lines.push(['DeepSeek 历史解读 · '+Object.keys(brief.stocks).length+' 只',brief.summary+'\n\n'+brief.risk])
  return '# 沪深京收盘研究 · '+study.date+'\n\n'+lines.map(([k,v])=>'## '+k+'\n\n'+v).join('\n\n')
}

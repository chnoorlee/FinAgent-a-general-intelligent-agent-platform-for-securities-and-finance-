import assert from 'node:assert/strict'
import test from 'node:test'
import {benchmarks, universe} from '../site/market.js'
import {buildResearch} from '../site/research.js'
import {inputFacts, validateBrief} from '../site/brief.js'
import {fmt, pct} from '../site/ui.js'
import * as view from '../site/views.js'

const filters = {q:'', pool:'', rating:'', industry:'', key:'final_score', dir:-1}

// Offline fixtures only. The last quote is intraday, the brief covers the previous close.
function fixture() {
  const dates=[]
  for (let t=Date.UTC(2024,0,1); dates.length<260; t+=86400000) {
    const d=new Date(t)
    if (d.getUTCDay()%6) dates.push(d.toISOString().slice(0,10))
  }
  function bars(item,i) {
    const close=dates.map((_,j)=>16+(i-12)*j/1000)
    close[close.length-1]=close.at(-2)*1.015
    return {name:item.id, ...item, source:'测试源', dates, close, change:.015,
      volume:dates.map((_,j)=>j===dates.length-1 ? 12000 : 20000),
      partial:true, asOf:dates.at(-1)+' 10:15:00'}
  }
  const data=buildResearch({stocks:universe.slice(0,24).map(bars),
    indices:benchmarks.slice(0,2).map(bars), failed:[benchmarks[2].id]})
  const date=dates.at(-2)
  data.brief={date, generatedAt:date+'T08:00:00.000Z', model:'deepseek-flash',
    summary:'样本走势出现分化。', risk:'历史回撤无法涵盖所有风险。',
    stocks:Object.fromEntries(data.stocks.map(s=>[s.id,s.mom_20d>0 ? '近月上涨，成交量持平。' :
      s.mom_20d<0 ? '近月下跌，成交量持平。' : '近月价格维持不变。'])),
    facts:Object.fromEntries(data.stocks.map(s=>[s.id,inputFacts(s)]))}
  assert.ok(validateBrief(data.brief))
  return data
}

test('intraday quotes retain their timestamp while evidence and model use closed bars',t=>{
  const data=fixture()
  assert.notEqual(data.date,data.completed_date)
  t.mock.method(Date,'now',()=>Date.parse(data.date+'T10:16:00+08:00'))
  const status=view.statusBar(data)
  assert.ok(status.includes(data.completed_date))
  assert.match(status,/盘中/)
  assert.ok(view.help(data).includes(data.failed[0]))
  assert.equal(view.tape(data).match(/data-index=/g).length,data.indices.length)
  assert.ok(view.modelPanel(data).includes(data.brief.summary))
  for (const s of data.stocks) {
    const quote=view.quotePanel(s,new Set(),250)
    for (const text of [s.asOf,fmt(s.close.at(-1)),'+1.50%','1.20 万股']) assert.ok(quote.includes(text))
    const evidence=view.evidence(s,data)
    for (const text of [s.decision_id,data.completed_date,pct(s.mom_20d,true),'1.00 倍']) assert.ok(evidence.includes(text))
    const assessment=view.assessment(s,data)
    for (const html of [assessment,evidence]) assert.ok(html.includes(data.brief.stocks[s.id]))
    assert.doesNotMatch(quote+assessment+evidence,/NaN|undefined|Infinity/)
  }
  for (const html of [status,view.tape(data),view.modelPanel(data)]) assert.doesNotMatch(html,/NaN|undefined|Infinity/)
})

test('missing, stale or mismatched observations cannot override current calculations',()=>{
  const data=fixture()
  const [first,second]=data.stocks
  const brief=data.brief
  const changed=structuredClone(brief)
  changed.facts[first.id][0]++
  const date=data.dates.at(-3)
  const stale={...brief,date,generatedAt:date+'T08:00:00.000Z'}
  assert.ok(validateBrief(stale) && validateBrief(changed))
  for (const candidate of [null,stale,changed]) {
    data.brief=candidate
    const report=view.modelPanel(data)+view.reportText(data)
    assert.ok(!report.includes(brief.summary) && !report.includes(brief.risk))
    assert.ok(!report.includes('（'+first.symbol+'）'))
    assert.equal(report.includes('（'+second.symbol+'）'),candidate===changed)
    assert.equal(view.report(data).includes('data-action="archive"'),candidate!==null)
    const detail=view.evidence(first,data)+view.assessment(first,data)
    assert.ok(!detail.includes(brief.stocks[first.id]))
    assert.ok(detail.includes(first.decision_id))
  }
  assert.ok(view.assessment(second,data).includes(brief.stocks[second.id]))
  assert.match(view.reportText(data),/个股解读 · 23 只/)
  assert.ok(view.archive(brief).includes(brief.summary))
})

test('screening and sorting do not mutate the ranked research pool',()=>{
  const {stocks}=fixture()
  const first=stocks[0], fav=new Set([first.symbol])
  const filter=overrides=>view.filtered(stocks,{...filters,...overrides},fav)
  assert.deepEqual(filter({pool:'star'}),[first])
  assert.deepEqual(filter({q:' '+first.symbol+' '}),[first])
  assert.deepEqual(filter({pool:'portfolio'}),stocks.filter(s=>s.weight>0))
  assert.deepEqual(filter({industry:first.industry}),stocks.filter(s=>s.industry===first.industry))
  assert.deepEqual(filter({rating:first.rating}),stocks.filter(s=>s.rating===first.rating))
  const sorted=filter({dir:1})
  assert.ok(sorted[0].final_score<sorted.at(-1).final_score)
  assert.equal(stocks[0],first)
  assert.match(view.table(filter({q:'不存在'}),fav,filters),/暂无匹配/)
})

test('report identifies held rows and displays the independent validation period',()=>{
  const data=fixture()
  const {brief,backtest:b}=data
  const md=view.reportText(data)
  assert.match(md,/个股解读 · 24 只/)
  assert.ok(!view.report(data).includes('data-action="archive"'))
  assert.doesNotMatch(view.risk(data)+view.report(data),/NaN|undefined|Infinity/)
  for (const s of data.stocks) assert.equal(md.includes(s.decision_id),s.weight>0)
  for (const text of [brief.summary,brief.risk,brief.model,b.out_of_sample.days+' 个持有日']) assert.ok(md.includes(text))
  for (const oos of [true,false]) {
    const stats=oos ? b.out_of_sample : b.full
    const html=view.backtest(b,oos)
    const baseline=b.dates.length-1-stats.days
    assert.ok(html.includes(b.dates[baseline+1]) && html.includes(b.dates.at(-1)))
    assert.ok(html.includes(stats.days+' 个持有日'))
    assert.ok(html.includes(pct(b.benchmark.at(-1)/b.benchmark[baseline]-1,true)))
    assert.doesNotMatch(html,/NaN|undefined|Infinity/)
  }
  assert.match(view.backtest(null,true),/不足/)
  assert.match(view.reportText({...data,backtest:null}),/不足/)
})

test('quote metadata and search text stay escaped in rendered HTML',()=>{
  const data=fixture(), fav=new Set()
  const s=data.stocks[0]
  const unsafe='"><em>测试</em>'
  s.name=s.industry=s.source=unsafe
  for (const html of [view.quotePanel(s,fav,20),view.controls(data,{...filters,q:unsafe},'screen'),
    view.table(data.stocks,fav,filters),view.statusBar(data),view.risk(data),view.report(data)]) {
    assert.match(html,/&quot;&gt;&lt;em&gt;/)
    assert.doesNotMatch(html,/<em>/)
  }
})
test('archive filters and exports dated evidence without a live quote or a synthetic ranking',()=>{
  const {brief}=fixture()
  const rows=view.archivedRows(brief,'银行','0')
  assert.equal(rows.length,3)
  assert.ok(rows.every((r,i)=>r.facts===brief.facts[r.id] && (!i||rows[i-1].facts[0]>=r.facts[0])))
  assert.deepEqual(view.archivedRows(brief,'茅台'),view.archivedRows(brief,'sh600519'))
  assert.equal(view.archivedRows(brief,'600519')[0].name,'贵州茅台')
  assert.match(view.archiveTable([]),/没有匹配/)
  assert.match(view.archiveTable(rows),/data-lookup="000001"/)
  for(const content of [view.archive(brief),view.archiveText(brief)]){
    for(const value of [brief.date,brief.summary,brief.risk,'平安银行',brief.stocks.sz000001])assert.ok(content.includes(value))
    assert.doesNotMatch(content,/最新价|相对评分|undefined|NaN/)
  }
})
test('heatmap reorders closing evidence for each period and links the matching note',()=>{
  const {brief}=fixture()
  for(const key of [0,1]) {
    const rows=view.archivedRows(brief,'',String(key))
    const html=view.heatmap(brief,key)
    assert.deepEqual([...html.matchAll(/data-note="([^"]+)"/g)].map(m=>m[1]),rows.map(row=>row.id))
    assert.ok(html.includes('上涨 '+rows.filter(r=>r.facts[key]>0).length))
    assert.ok(html.includes('下跌 '+rows.filter(r=>r.facts[key]<0).length))
    for(const {id,text,facts} of rows) {
      assert.ok(view.stockNote(brief,id).includes(text))
      assert.ok(html.includes(pct(facts[key]/10000,true)))
    }
  }
})

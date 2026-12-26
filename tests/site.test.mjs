import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import * as view from '../site/views.js'

const data = JSON.parse(readFileSync(new URL('../site/snapshot.json', import.meta.url), 'utf8'))
const fav = new Set([data.stocks[0].symbol])
const filters = { q: '', pool: '', rating: '', industry: '', key: 'final_score', dir: -1 }

test('each decision has a chart, visible evidence and score that reconciles to signals', () => {
  for (const s of data.stocks) {
    const html = view.quotePanel(s, fav, 120) + view.assessment(s) + view.evidence(s, data)
    assert.doesNotMatch(html, /NaN|undefined|Infinity/)
    assert.ok(html.includes(s.decision_id))
    let total = 0, weight = 0
    for (const signal of s.signals) {
      assert.ok(html.includes(signal.signal_id))
      total += signal.score * signal.confidence
      weight += signal.confidence
    }
    assert.ok(Math.abs(s.final_score - (1 + total / weight) / 2) < 1e-6)
  }
})

test('screening, favorites and portfolio filtering use the same snapshot', () => {
  const filter = overrides => view.filtered(data.stocks, {...filters, ...overrides}, fav)
  assert.equal(filter({pool:'star'})[0], data.stocks[0])
  assert.equal(filter({pool:'portfolio'}).length, data.stages.portfolio)
  assert.equal(filter({rating:'A'}).length, 2)
  assert.equal(filter({q:' 000039 '}).length, 1)
  assert.equal(filter({q:'不存在'}).length, 0)
  const sorted = filter({dir:1})
  assert.ok(sorted[0].final_score < sorted.at(-1).final_score)
  assert.equal(data.stocks[0], sorted.at(-1))
})

test('report and risk page show actual holdings and separate backtest status', () => {
  const md = view.reportText(data)
  for (const s of data.stocks) assert.equal(md.includes(s.decision_id), s.weight > 0)
  assert.match(md, /合成数据/)
  assert.match(md, /108 个模拟交易日.*未通过/)
  const pages = [view.tape(data),view.risk(data),view.report(data),view.table(data.stocks,fav,filters)]
  for(const oos of [true,false]) pages.push(view.backtest(data.backtest,oos))
  for(const html of pages) assert.doesNotMatch(html,/NaN|undefined|Infinity/)
})

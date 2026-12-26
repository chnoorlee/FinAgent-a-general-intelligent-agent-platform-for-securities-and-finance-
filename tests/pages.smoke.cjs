// Manual integration check against the deployed page and its actual providers.
// Never log response bodies or make model requests.
const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const target=process.env.FINAGENT_TARGET||'vercel'
assert.ok(['vercel','pages'].includes(target),'Unknown public site')
const home='https://finagent-desk.vercel.app/'
const pages='https://chnoorlee.github.io/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/'
const url=target==='vercel'?home:pages

async function openSite(page) {
  const {validateBrief}=await import('../site/brief.js')
  const path=target==='vercel'?'/api/brief':'./brief.json'
  const [response,market]=await Promise.all([
    page.waitForResponse(new URL(path,url).href),
    page.waitForResponse('https://finagent-desk.vercel.app/api/market'),
    page.goto(url)
  ])
  assert.equal(response.status(),200,'Closing report fetch failed')
  assert.match(response.headers()['content-type'],/^application\/json\b/i)
  const brief=await response.json()
  assert.ok(validateBrief(brief),'Invalid closing report')
  if(target==='vercel'){
    assert.equal(response.headers()['x-finagent-date'],brief.date)
    assert.ok(['github','bundled'].includes(response.headers()['x-finagent-source']))
  }
  console.log('Verified closing report:',target,brief.date,response.headers()['x-finagent-source']||'static')
  return {brief,market}
}

async function checkMarket(page,response,open,requests) {
  const {quoteBoard}=await import('../site/quotes.js')
  assert.equal(response.status(),200,'Market snapshot fetch failed')
  assert.match(response.headers()['content-type'],/^application\/json\b/i)
  const book=quoteBoard(await response.json())
  assert.equal(response.headers()['x-finagent-date'],book.date)
  await page.locator('nav a[aria-current][href="#market"]').waitFor({state:'attached'})
  await page.locator('#quote-status').filter({hasNotText:'正在核对'}).waitFor()
  assert.equal(await page.locator('time').innerText(),book.date)
  const listed=book.rows.filter(s=>s.time)
  const count=async n=>assert.equal(await page.locator('.pager span').first().innerText(),
    '共 '+n.toLocaleString('en-US')+' 只')
  await count(listed.length)
  const rows=page.locator('.board-table tbody tr')
  assert.equal(await rows.count(),50)
  await page.locator('.pager [aria-label="下一页"]').first().click()
  assert.equal(await page.locator('[data-page-select]').first().inputValue(),'2')
  await page.locator('.venues [data-group="bj"]').click()
  await count(listed.filter(s=>s.exchange==='bj').length)
  await page.locator('.board-table [data-order="symbol"]').click()
  await page.locator('.board-table th[aria-sort="ascending"] [data-order="symbol"]').waitFor()
  const item=book.byCode.get('920002')
  assert.equal(item?.exchange,'bj')
  const lookup=page.locator('.board-table [data-lookup="920002"]')
  for(const q of [item.letters.toUpperCase(),item.name,item.symbol]){
    await page.locator('#board-query').fill(q)
    assert.ok((await lookup.innerText()).includes(item.name))
  }
  await count(1)
  assert.equal(requests.length,0,'Passive browsing must not request model analysis')
  await lookup.click()
  const modal=page.locator('dialog[open]')
  assert.ok((await modal.locator('#dialog-title').innerText()).includes(item.symbol))
  if(item.price){
    await modal.locator('.snapshot-fields').waitFor()
    assert.ok((await modal.innerText()).includes(book.date+' '+item.time))
  }
  await modal.locator('[data-insight-panel][data-state="error"]').waitFor()
  assert.deepEqual(requests.map(x=>x.symbol),[item.symbol])
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'detached'})
  const star=page.locator('.board-table [data-star="920002"]')
  await star.click()
  await open('star')
  await count(1)
  assert.equal(await star.getAttribute('aria-pressed'),'true')
  await star.click()
  await page.locator('#board-rows .empty').waitFor()
  await open('market')
  await count(listed.length)
  console.log('Verified public market:',book.date,listed.length,'observations,',book.quoted,'traded',response.headers()['x-finagent-source'])
}

async function checkChart(page) {
  const plot=page.locator('main .chart-panel .plot')
  await page.locator('main [data-chart="candle"]').click()
  assert.match(await plot.getAttribute('aria-valuetext'),/开盘.*最高.*最低.*成交量/)
  const toggle=page.locator('main [data-action="averages"]')
  assert.equal(await plot.locator('[data-ma]').count(),2)
  assert.match(await plot.getAttribute('aria-valuetext'),/MA5.*MA20/)
  await toggle.click()
  assert.equal(await plot.locator('[data-ma]').count(),0)
  assert.doesNotMatch(await plot.getAttribute('aria-valuetext'),/MA5/)
  await toggle.click()
  await plot.press('End')
  const last=Number(await plot.getAttribute('aria-valuenow'))
  await plot.press('ArrowLeft')
  assert.equal(Number(await plot.getAttribute('aria-valuenow')),last-1)
  await page.locator('main [data-chart="line"]').click()
  assert.doesNotMatch(await plot.getAttribute('aria-valuetext'),/开盘/)
  assert.equal(await plot.locator('[data-ma]').count(),2)
}

async function checkMap(page,brief,requests) {
  const before=requests.length
  await page.locator('#board-query').fill('601288')
  const stock=page.locator('#board-rows [data-lookup="601288"]')
  await stock.waitFor()
  assert.equal(requests.length,before,'Searching must not call the model')
  await stock.click()
  await page.locator('dialog[open] [data-insight-panel][data-symbol="601288"][data-state="error"]').waitFor()
  assert.equal(requests.length,before+1)
  assert.equal(requests.at(-1).symbol,'601288')
  assert.deepEqual(Object.keys(requests.at(-1)).sort(),['date','symbol'])
  await page.keyboard.press('Escape')
  await page.locator('dialog[open]').waitFor({state:'detached'})
  await page.locator('main a[href="#archive"]').click()
  const archive=page.locator('main .archive')
  await archive.waitFor()
  const total=Object.keys(brief.stocks).length
  assert.equal(await archive.locator('.archive-table tbody tr').count(),total)
  assert.equal(await archive.locator('[data-note]').count(),total)
  assert.ok((await archive.locator('.archive-copy').innerText()).includes(brief.summary),'Closing report mismatch')
  await archive.locator('[data-heat="1"]').click()
  await archive.locator('[data-heat="1"][aria-pressed="true"]').waitFor()
  const tile=archive.locator('[data-note]').first()
  const id=await tile.getAttribute('data-note')
  await tile.click()
  assert.ok((await page.locator('dialog[open] .opinion').innerText()).includes(brief.stocks[id]),'Stock note mismatch')
  await page.keyboard.press('Escape')
  await page.locator('dialog[open]').waitFor({state:'detached'})
  console.log('Verified DeepSeek selection and archive without paid API calls')
}

const formatted=n=>n.toLocaleString('en-US')
const displayNumber=n=>n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})
const studyAPI=home+'api/study'
const studyURLs=new Set([studyAPI,pages+'study.json'])

async function checkCSV(page,count,label) {
  const [download]=await Promise.all([
    page.waitForEvent('download'),
    page.locator('.tools [data-action="download"]').click()
  ])
  try {
    assert.match(download.suggestedFilename(),/\.csv$/i)
    const chunks=[]
    for await(const chunk of await download.createReadStream())chunks.push(chunk)
    const lines=Buffer.concat(chunks).toString('utf8').trim().split(/\r?\n/)
    assert.ok(lines[0].includes(label),'Unexpected CSV column headings')
    assert.equal(lines.length,count+1,'Export should include the complete selection')
  } finally {await download.delete()}
}

async function checkScreen(page,responses) {
  const {decodeStudy}=await import('../site/study.js')
  const screen=page.locator('.lab-screen')
  await screen.waitFor()
  const date=await screen.locator('.panel-title .hint').innerText()
  const response=responses.find(r=>r.ok()&&r.url()===studyAPI&&date.includes(r.headers()['x-finagent-date']))||
    responses.find(r=>r.ok()&&r.url()!==studyAPI)
  assert.ok(response,'No matching public study response')
  assert.match(response.headers()['content-type'],/^application\/json\b/i)
  const study=decodeStudy(await response.json())
  assert.ok(date.includes(study.date),'Displayed scoring date differs from the public release')
  if(response.url()===studyAPI)assert.match(response.headers()['x-finagent-source'],/^(published|cached)$/)
  const {total,scores,missing,counts}=study
  assert.equal(scores.length+missing.length,total)
  for(const n of [scores.length,total])assert.ok((await screen.locator('.lab-coverage').innerText()).includes(formatted(n)))
  const rows=page.locator('.lab-table tbody tr')
  const count=async n=>assert.ok((await page.locator('[data-lab-count]').innerText()).includes('共 '+formatted(n)+' 只'))
  await count(scores.length)
  assert.equal(await rows.count(),50)
  const first=()=>rows.first().locator('.name-cell').getAttribute('data-lookup')
  assert.equal(await first(),scores[0].symbol)
  await page.locator('[data-lab-page="2"]').click()
  assert.equal(await first(),scores[50].symbol)
  await page.locator('[data-lab-sort="score"]').click()
  assert.equal(await rows.first().locator('.lab-score b').innerText(),displayNumber(scores.at(-1).score))
  await page.locator('[data-lab-reset]').click()
  const field=name=>page.locator(`[data-lab-input="${name}"]`)
  for(const market of ['sh','sz','bj']){
    await field('market').selectOption(market)
    await count(counts[market])
    assert.equal(await first(),scores.find(s=>s.id.startsWith(market)).symbol)
  }
  await checkCSV(page,counts.bj,'AI 评分')
  const selected=await first()
  await rows.first().locator('[data-star]').click()
  await field('scope').selectOption('star')
  await count(1)
  assert.equal(await first(),selected)
  await rows.first().locator('[data-star]').click()
  await count(0)
  await field('scope').selectOption('all')
  await field('score').selectOption('80')
  await count(scores.filter(s=>s.id.startsWith('bj')&&s.score>=80).length)
  await page.locator('[data-lab-missing]').click()
  await count(missing.length)
  if(missing.length){
    const {reason}=missing[0]
    await field('reason').selectOption(reason)
    await count(missing.filter(s=>s.reason===reason).length)
    assert.equal(await rows.first().locator('.lab-reason').innerText(),reason)
    assert.equal(await page.locator('.lab-score').count(),0)
  }
  await page.locator('[data-lab-reset]').click()
  console.log('Verified public study:',study.date,response.headers()['x-finagent-source']||'static',
    total,'listed,',scores.length,'scored,',missing.length,'excluded',counts)
  return study
}

async function checkDesk(page,open,study) {
  const {universe}=await import('../site/market.js')
  // Use liquid symbols outside the old research list. Retry only unavailable price history.
  const candidates=['601288','601939','601857'].map(code=>study.byCode.get(code))
    .filter(s=>s?.score!=null&&!universe.some(x=>x.id===s.id))
  assert.ok(candidates.length,'No eligible liquid symbol outside the archived research set')
  const modal=page.locator('dialog[open]')
  const panel=page.locator('main .assessment [data-score]')
  const plot=page.locator('main .chart-panel .plot svg')
  for(const [i,s] of candidates.entries()){
    if(i)await open('screen')
    await page.locator('[data-lab-input="query"]').fill(s.symbol)
    const row=page.locator('.lab-table tbody tr')
    assert.equal(await row.count(),1)
    await row.locator(`.name-cell[data-lookup="${s.symbol}"]`).click()
    const model=modal.locator('#lookup-model')
    assert.equal(Number(await model.locator('[data-score]').getAttribute('data-score')),s.score)
    const modalPlot=modal.locator('.plot svg')
    const retry=modal.locator('#pending [data-lookup]')
    await modalPlot.or(retry).first().waitFor()
    if(await retry.isVisible()){
      await retry.click()
      await modalPlot.or(retry).first().waitFor()
    }
    const chartInModal=await modalPlot.isVisible()
    await model.locator(`button[data-stock="${s.symbol}"]`).click()
    await modal.waitFor({state:'detached'})
    await page.waitForURL(url+'#desk/'+s.symbol)
    assert.equal(Number(await panel.getAttribute('data-score')),s.score)
    const retryDesk=page.locator('#desk-chart button[data-stock]')
    await plot.or(retryDesk).first().waitFor()
    if(await retryDesk.isVisible()){
      await retryDesk.click()
      await plot.or(retryDesk).first().waitFor()
    }
    if(!await plot.isVisible()){
      console.log('Daily chart unavailable for',s.symbol)
      continue
    }
    assert.ok((await page.locator('main .chart-panel .code').innerText()).includes(s.symbol))
    await page.locator('.assessment .soft[data-action="evidence"]').click()
    await modal.locator('.evidence').waitFor()
    assert.equal(await modal.locator('.evidence dd').count(),study.model.features.length)
    assert.ok((await modal.locator('.evidence').innerText()).includes(study.model.trainedThrough))
    assert.doesNotMatch(await modal.innerText(),/NaN|Infinity|undefined/)
    await page.keyboard.press('Escape')
    await modal.waitFor({state:'detached'})
    await checkChart(page)
    await page.setViewportSize({width:375,height:812})
    await checkChart(page)
    await checkWidth(page)
    await page.setViewportSize({width:1440,height:900})
    console.log('Verified AI detail and daily chart:',s.symbol,'modal chart loaded:',chartInModal)
    return
  }
  throw Error('No usable daily chart for a scored non-archive stock')
}

async function checkBacktest(page,study) {
  const b=study.backtest
  const chart=page.locator('.backtest .plot')
  await chart.locator('svg').waitFor()
  const stats=page.locator('[data-lab-stats]')
  for(const key of ['full','oos']){
    await page.locator(`[data-lab-period="${key}"]`).click()
    const period=key==='oos'?b.out_of_sample:b.full
    const start=b.dates.length-period.days-1
    assert.equal(Number(await chart.getAttribute('aria-valuemax')),period.days)
    const text=await stats.innerText()
    assert.ok(text.includes(b.dates[start])&&text.includes(b.dates.at(-1)))
    assert.ok(text.includes(displayNumber(100*period.total_return)+'%'))
    const benchmark=(b.benchmark.at(-1)/b.benchmark[start]-1)*100
    assert.ok(text.includes(displayNumber(benchmark)+'%'))
  }
  await checkCSV(page,b.out_of_sample.days+1,'策略净值')
  const verdict=page.locator('main .gates').locator('..').locator('.badge')
  assert.equal(await verdict.innerText(),b.oos_passes_gate?'通过':'未通过')
  const code=b.symbols.find(v=>v.startsWith('920'))
  assert.ok(code,'No Beijing-listed symbol in historical decisions')
  await page.locator('[data-lab-audit]').fill(code)
  const match=page.locator(`[data-lab-audit-result] [data-lookup="${code}"]`)
  assert.match(await match.innerText(),/曾入池/)
  assert.equal(await page.locator('.lab-audit details [data-lookup]').count(),b.holdings.length)
  console.log('Verified weekly strategy:',b.universe,'eligible,',b.rebalances,'decisions,',b.out_of_sample.days,'out-of-sample returns')
}

async function checkWidth(page) {
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),375,'Mobile horizontal overflow')
}

async function check(page) {
  const errors=[],responses=[]
  const requests=[]
  // Intercept before any navigation. Keep automated smoke checks entirely unbilled.
  await page.route('**/api/insight*',route=>{
    if(route.request().method()==='POST')requests.push(route.request().postDataJSON())
    return route.fulfill({status:503,headers:{'Access-Control-Allow-Origin':new URL(url).origin}})
  })
  const network=new Map()
  const count=key=>network.set(key,(network.get(key)||0)+1)
  page.on('pageerror',e=>errors.push(e.name))
  page.on('requestfailed',r=>count(new URL(r.url()).hostname+' request failed'))
  page.on('response',r=>{
    count(new URL(r.url()).hostname+' '+r.status())
    if(studyURLs.has(r.url()))responses.push(r)
  })
  page.setDefaultTimeout(50000)
  const open=async hash=>{
    if(await page.locator('.mobile').isVisible())await page.locator('.mobile').click()
    await page.locator(`nav a[href="#${hash}"]`).click()
    await page.locator(`nav a[aria-current][href="#${hash}"]`).waitFor({state:'attached'})
  }
  const {brief,market}=await openSite(page)
  await checkMarket(page,market,open,requests)
  assert.equal(await page.locator('footer a').first().getAttribute('href'),home)
  assert.equal(await page.locator('header .main-link').isVisible(),target==='pages')
  for(const [id,label] of [['desk','AI 深度评分'],['screen','智能选股'],['map','深度解读']]){
    assert.equal(await page.locator(`nav a[href="#${id}"]`).getAttribute('aria-label'),label)
  }
  await open('screen')
  const study=await checkScreen(page,responses)
  await checkDesk(page,open,study)
  if(target==='pages'){
    await page.evaluate(()=>{location.hash='desk/000000'})
    await page.waitForURL(url+'#desk')
    assert.equal(await page.locator('header .main-link').getAttribute('href'),home+'#desk')
  }
  await open('map')
  if(target==='pages')assert.equal(await page.locator('header .main-link').getAttribute('href'),home+'#map')
  await checkMap(page,brief,requests)
  await open('risk')
  await page.locator('.limit progress').first().waitFor()
  const holdings=page.locator('.lab-table tbody .name-cell')
  assert.deepEqual(await holdings.evaluateAll(els=>els.map(el=>el.dataset.lookup)),
    study.scores.slice(0,study.backtest.top_n).map(s=>s.symbol))
  await open('test')
  await checkBacktest(page,study)
  await open('report')
  const report=await page.locator('main .study-report').innerText()
  assert.doesNotMatch(report,/NaN|Infinity|undefined/)
  assert.ok(report.includes(study.date),'Unexpected research report date')
  assert.ok(report.includes('已评分 '+study.scores.length+' 只'))
  assert.match(report,/DeepSeek 历史解读/)
  await page.setViewportSize({width:375,height:812})
  await checkWidth(page)
  for(const [route,selector] of [['screen','.lab-table'],['risk','.limit progress'],['test','.backtest .plot svg'],['market','.board-table']]){
    await open(route)
    await page.locator(selector).first().waitFor()
    await checkWidth(page)
  }
  await open('map')
  await checkWidth(page)
  await checkMap(page,brief,requests)
  await checkWidth(page)
  assert.deepEqual(errors,[])
  console.log('Browser network results',Object.fromEntries(network))
}
;(async()=>{
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  try{
    await check(await browser.newPage({viewport:{width:1440,height:900}}))
  } finally {await browser.close()}
})().catch(error=>{console.error(error.message);process.exitCode=1})

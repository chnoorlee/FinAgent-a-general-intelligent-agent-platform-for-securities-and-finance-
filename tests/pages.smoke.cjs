// Manual integration check against the deployed page and its actual providers.
// Never log response bodies or make model requests.
const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const target=process.env.FINAGENT_TARGET||'vercel'
assert.ok(['vercel','pages'].includes(target),'Unknown public site')
const url=target==='vercel'
  ? 'https://finagent-desk.vercel.app/'
  : 'https://chnoorlee.github.io/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/'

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

async function checkMarket(page,response,open) {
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
  await lookup.click()
  const modal=page.locator('dialog[open]')
  assert.ok((await modal.locator('#dialog-title').innerText()).includes(item.symbol))
  if(item.price){
    await modal.locator('.snapshot-fields').waitFor()
    assert.ok((await modal.innerText()).includes(book.date+' '+item.time))
  }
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

async function checkMap(page,brief) {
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
}

async function check(page) {
  const errors=[]
  const network=new Map()
  const count=key=>network.set(key,(network.get(key)||0)+1)
  page.on('pageerror',e=>errors.push(e.name))
  page.on('requestfailed',r=>count(new URL(r.url()).hostname+' request failed'))
  page.on('response',r=>count(new URL(r.url()).hostname+' '+r.status()))
  page.setDefaultTimeout(50000)
  const open=async hash=>{
    if(await page.locator('.mobile').isVisible())await page.locator('.mobile').click()
    await page.locator(`nav a[href="#${hash}"]`).click()
    await page.locator(`nav a[aria-current][href="#${hash}"]`).waitFor({state:'attached'})
  }
  const {brief,market}=await openSite(page)
  await checkMarket(page,market,open)
  await open('desk')
  await page.locator('.chart-panel .plot svg,main [role="alert"]').first().waitFor()
  console.log('Browser network results',Object.fromEntries(network))
  if(await page.locator('main [role="alert"]').count()){
    const n=await page.locator('.archive-table tbody tr').count()
    console.log('Quote coverage unavailable. Archived observations:',n)
    assert.ok(n>=24,'Missing closing archive during quote outage')
    throw Error('Public browser could not retrieve a complete live research pool')
  }
  const indices=await page.locator('.quote').count()
  const home='https://finagent-desk.vercel.app/'
  assert.equal(await page.locator('footer a').first().getAttribute('href'),home)
  assert.equal(await page.locator('header .main-link').isVisible(),target==='pages')
  const date=await page.locator('time').innerText()
  assert.match(date,/^20\d\d-\d\d-\d\d$/)
  assert.ok(indices>=1 && indices<=4)
  if(target==='pages'){
    // The app normalizes unknown tickers with replaceState, without a hashchange event.
    await page.evaluate(()=>{location.hash='desk/000000'})
    await page.waitForURL(url+'#desk')
    assert.equal(await page.locator('header .main-link').getAttribute('href'),home+'#desk')
  }
  await checkChart(page)
  await open('map')
  if(target==='pages')assert.equal(await page.locator('header .main-link').getAttribute('href'),home+'#map')
  await checkMap(page,brief)
  await open('screen')
  const stocks=await page.locator('#rows tbody tr').count()
  assert.ok(stocks>=24 && stocks<=30)
  console.log('Verified public session:',date,stocks,'stocks,',indices,'indices')
  await open('risk')
  await page.locator('.limit progress').first().waitFor()
  await open('test')
  const backtest=await page.locator('.backtest').count()
  if(backtest) await page.locator('[data-period="oos"]').click()
  await open('report')
  const text=await page.locator('main .report').innerText()
  assert.match(text,/DeepSeek 解读/)
  assert.doesNotMatch(text,/NaN|Infinity|undefined/)
  const matched=Number(text.match(/个股解读 · (\d+) 只/)?.[1]||0)
  console.log('Backtest available:',Boolean(backtest),'Matched model observations:',matched)
  if(!matched){
    await page.locator('main [data-action="archive"]').click()
    await checkMap(page,brief)
  }
  await open('desk')
  await page.setViewportSize({width:375,height:812})
  await checkChart(page)
  await open('map')
  await checkMap(page,brief)
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),375)
  await open('report')
  await page.locator('main .report').waitFor()
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),375)
  await open('market')
  await page.locator('.board-table').waitFor()
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),375)
  assert.deepEqual(errors,[])
}
;(async()=>{
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  try{
    await check(await browser.newPage({viewport:{width:1440,height:900}}))
  } finally {await browser.close()}
})().catch(error=>{console.error(error.message);process.exitCode=1})

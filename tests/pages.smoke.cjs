// Manual integration check against the deployed page and its actual providers.
// Never log response bodies or make model requests.
const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const url='https://chnoorlee.github.io/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/'

async function check(page) {
  const errors=[]
  const network=new Map()
  const count=key=>network.set(key,(network.get(key)||0)+1)
  page.on('pageerror',e=>errors.push(e.name))
  page.on('requestfailed',r=>count(new URL(r.url()).hostname+' request failed'))
  page.on('response',r=>count(new URL(r.url()).hostname+' '+r.status()))
  page.setDefaultTimeout(50000)
  await page.goto(url)
  await page.locator('.chart-panel .plot svg,main [role="alert"]').first().waitFor()
  console.log('Browser network results',Object.fromEntries(network))
  if(await page.locator('main [role="alert"]').count()){
    const n=await page.locator('.archive-table tbody tr').count()
    console.log('Quote coverage unavailable. Archived observations:',n)
    assert.ok(n>=24,'Missing closing archive during quote outage')
    throw Error('Public browser could not retrieve a complete live research pool')
  }
  const indices=await page.locator('.quote').count()
  const date=await page.locator('time').innerText()
  assert.match(date,/^20\d\d-\d\d-\d\d$/)
  assert.ok(indices>=1 && indices<=4)
  const open=async hash=>{
    await page.locator(`nav a[href="#${hash}"]`).click()
    await page.locator(`nav a[aria-current][href="#${hash}"]`).waitFor({state:'attached'})
  }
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
    assert.ok(await page.locator('dialog .archive-table tbody tr').count()>=24)
    await page.keyboard.press('Escape')
  }
  await open('desk')
  await page.setViewportSize({width:375,height:812})
  await page.locator('.mobile').click()
  await open('report')
  await page.locator('main .report').waitFor()
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),375)
  assert.deepEqual(errors,[])
}
;(async()=>{
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  try{
    await check(await browser.newPage({viewport:{width:1440,height:900}}))
  } finally {await browser.close()}
})().catch(error=>{console.error(error.message);process.exitCode=1})

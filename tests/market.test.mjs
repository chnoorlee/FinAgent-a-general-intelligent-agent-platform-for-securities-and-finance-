import assert from 'node:assert/strict'
import test from 'node:test'
import {benchmarks, loadBars, loadMarket, universe} from '../site/market.js'
import handler from '../api/bars.mjs'

// Transport fixtures only. No test inputs are imported by the public application.
const series = () => [
  ['2026-12-24','12.1','12.06','12.15','12.01','837894'],
  ['2026-12-25','12.05','12.06','12.13','12.01','800925']
]

function firstSource(id) {
  const quote = [{sh:'1',sz:'51',bj:'62'}[id.slice(0,2)],'平安银行',id.slice(2),'12.06','12.06']
  quote[30] = '20261225161500'
  return {code:0,data:{[id]:{qfqday:series(),qt:{[id]:quote}}}}
}

function secondSource() {
  const klines = series().map(row=>row.join(',')+',968212327.33,1.00,0.00,0.00,0.41')
  return {rc:0,data:{market:0,code:'000001',name:'平安银行',klines}}
}

function useFeed(t, read, clock='2026-12-26T00:00:00Z') {
  t.mock.method(Date, 'now', () => Date.parse(clock))
  return t.mock.method(globalThis,'fetch', async (url, options)=>{
    assert.equal(options.credentials,'omit')
    assert.equal(options.redirect,'error')
    await Promise.resolve()
    return Response.json(await read(new URL(url)))
  })
}

test('coverage has unique exchange-qualified IDs, shares, dates and source timestamps',async t=>{
  assert.equal(new Set([...universe,...benchmarks].map(s=>s.id)).size,34)
  const fetch = useFeed(t,()=>firstSource('sz000001'))
  const [data,other] = await Promise.all([loadBars('sz000001'),loadBars('sz000001')])
  assert.equal(fetch.mock.callCount(),1)
  assert.equal(data,other)
  assert.deepEqual(data,{
    id:'sz000001',name:'平安银行',source:'腾讯财经',dates:['2026-12-24','2026-12-25'],
    opens:[12.10,12.05],highs:[12.15,12.13],lows:[12.01,12.01],
    close:[12.06,12.06],volume:[83789400,80092500],asOf:'2026-12-25 16:15:00',partial:false,change:0
  })
  await loadBars('sz000001')
  assert.equal(fetch.mock.callCount(),2)
})

test('Tencent STAR daily volume already uses shares',async t=>{
  useFeed(t,()=>firstSource('sh688001'))
  assert.equal((await loadBars('sh688001')).volume.at(-1),800925)
})

test('a stale primary quote or invalid response triggers an independent checked feed', async t=>{
  const primary = firstSource('sz000001')
  primary.data.sz000001.qt.sz000001[30]='20261224151500'
  const secondary = secondSource()
  useFeed(t,url=>url.hostname==='web.ifzq.gtimg.cn'?primary:secondary)
  const data = await loadBars('sz000001')
  assert.equal(data.source,'东方财富')
  assert.equal(data.asOf,'2026-12-25')
  assert.deepEqual(data.opens,[12.10,12.05])
  assert.deepEqual(data.highs,[12.15,12.13])
  assert.deepEqual(data.lows,[12.01,12.01])
  assert.deepEqual(data.close,[12.06,12.06])
  assert.equal(data.volume.at(-1),80092500)
  assert.equal(data.change,0)
  secondary.data.market = 1
  await assert.rejects(loadBars('sz000001'))
})

test('invalid identifiers, dates, prices and malformed payloads never produce a quote', async t=>{
  const payload=firstSource('sz000001')
  const fetch = useFeed(t,url=>url.hostname==='web.ifzq.gtimg.cn'?payload:{rc:1})
  for (const invalid of [null,'sh000001?x','sz600519','sz000001,day','sz000001/','000001']) {
    await assert.rejects(loadBars(invalid))
  }
  assert.equal(fetch.mock.callCount(),0)
  for (const [col,invalid] of [[0,'2026-12-24'],[0,'2026-12-28'],[1,''],[2,'13.99'],
    [3,'NaN'],[3,'12.05'],[4,'-1'],[4,'12.06'],[5,'0']]) {
    const rows=series()
    rows[1][col]=invalid
    payload.data.sz000001.qfqday = rows
    await assert.rejects(loadBars('sz000001'))
  }
})

test('calendar and intraday guards use Shanghai time',async t=>{
  const primary = firstSource('sz000001')
  primary.data.sz000001.qt.sz000001[30]='20261225103500'
  useFeed(t,()=>primary,'2026-12-25T02:36:00Z')
  assert.equal((await loadBars('sz000001')).partial,true)
  Date.now.mock.mockImplementation(()=>Date.parse('2027-01-11T00:00:00Z'))
  await assert.rejects(loadBars('sz000001'))
})

test('an intraday bar never borrows a newer quote timestamp when prices disagree', async t=>{
  const primary=firstSource('sz000001')
  const quote=primary.data.sz000001.qt.sz000001
  quote[30]='20261225103500'
  useFeed(t,()=>primary,'2026-12-25T02:36:00Z')
  assert.equal((await loadBars('sz000001')).asOf,'2026-12-25 10:35:00')
  quote[3]='12.07'
  const bar=await loadBars('sz000001')
  assert.equal(bar.asOf,'2026-12-25')
  assert.equal(bar.partial,true)
  assert.equal(bar.close.at(-1),12.06)
  assert.equal(bar.change,0)
})

test('lagging quotes expire after the close and date-only bars allow for publication delay',async t=>{
  const primary=firstSource('sz000001')
  const quote=primary.data.sz000001.qt.sz000001
  quote[30]='20261225145959'
  useFeed(t,url=>url.hostname==='web.ifzq.gtimg.cn'?primary:secondSource(),'2026-12-25T07:01:00Z')
  assert.equal((await loadBars('sz000001')).partial,true)
  quote[30]='20261225150000'
  assert.equal((await loadBars('sz000001')).partial,false)
  quote[3]='12.09'
  const fallback=await loadBars('sz000001')
  assert.equal(fallback.source,'东方财富')
  assert.equal(fallback.partial,true)
  quote[3]='12.06'
  quote[30]='20261225145959'
  for (const clock of ['2026-12-25T07:05:00Z','2026-12-26T00:00:00Z']) {
    Date.now.mock.mockImplementation(()=>Date.parse(clock))
    const final=await loadBars('sz000001')
    assert.equal(final.source,'东方财富')
    assert.equal(final.partial,false)
  }
})

test('prefer adjusted bars when both exist, preserve a day-only response without adjustments',async t=>{
  const primary=firstSource('sz000001')
  const item=primary.data.sz000001
  item.day=series()
  item.day[0]=['2026-12-24','12.07','12.04','12.10','11.99','837894']
  useFeed(t,url=>{
    assert.match(url.searchParams.get('param'),/,qfq$/)
    return primary
  })
  const firstBar=s=>[s.dates[0],s.opens[0],s.highs[0],s.lows[0],s.close[0]]
  assert.deepEqual(firstBar(await loadBars('sz000001')),['2026-12-24',12.10,12.15,12.01,12.06])
  delete item.qfqday
  assert.deepEqual(firstBar(await loadBars('sz000001')),['2026-12-24',12.07,12.10,11.99,12.04])
})

test('historical halts remain identifiable without treating a suspended stock as current',async t=>{
  const primary=firstSource('sz000001')
  const rows=primary.data.sz000001.qfqday
  useFeed(t,url=>url.hostname==='web.ifzq.gtimg.cn'?primary:{rc:1})
  rows[0][5]='0'
  assert.deepEqual((await loadBars('sz000001')).volume,[0,80092500])
  rows[1][5]='0'
  await assert.rejects(loadBars('sz000001'))
})

test('bounded concurrency and stable partial coverage when one provider pair fails',async t=>{
  let running=0, peak=0
  useFeed(t,async url=>{
    const id=url.searchParams.get('param')?.split(',')[0]
    if (!id || id==='sh600519') throw new Error('offline')
    peak=Math.max(peak,++running)
    await new Promise(resolve=>setImmediate(resolve))
    running--
    return firstSource(id)
  })
  const {stocks,indices,failed} = await loadMarket()
  assert.equal(peak,5)
  assert.deepEqual(failed,['sh600519'])
  assert.deepEqual(stocks.map(s=>s.id),universe.slice(1).map(s=>s.id))
  assert.deepEqual(indices.map(i=>i.name),benchmarks.map(i=>i.name))
})

test('stop new requests when no benchmark can establish a calendar',async t=>{
  const fetch=useFeed(t,()=>{throw new Error('offline')})
  const market=await loadMarket({spacing:1})
  assert.deepEqual(market.failed,[...benchmarks,...universe].map(item=>item.id))
  assert.equal(fetch.mock.callCount(),benchmarks.length*2)
})

test('an expired request budget marks every unrequested quote unavailable',async t=>{
  const fetch=useFeed(t,()=>{
    Date.now.mock.mockImplementation(()=>Date.parse('2026-12-26T00:00:15Z'))
    throw new Error('unreachable')
  })
  const market=await loadMarket()
  assert.deepEqual(market.failed,[...benchmarks,...universe].map(item=>item.id))
  assert.equal(market.stocks.length + market.indices.length,0)
  assert.equal(fetch.mock.callCount(),10)
})
async function requestBars(query,method='GET') {
  const req={method,url:'/api/bars'+query,headers:{authorization:'private'}}
  const res={headers:{},setHeader(key,value){this.headers[key.toLowerCase()]=value},end(body){this.body=body}}
  await handler(req,res)
  return res
}

function useBrowser(t,hostname) {
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'window')
  Object.defineProperty(globalThis,'window',{configurable:true,value:{location:{hostname,origin:'https://'+hostname}}})
  t.after(()=>{
    if(descriptor)Object.defineProperty(globalThis,'window',descriptor)
    else delete globalThis.window
  })
}

test('Beijing bars require the correct exchange on either upstream',async t=>{
  const id='bj920002'
  const primary=firstSource(id)
  const secondary=secondSource()
  secondary.data.code=id.slice(2)
  let secid
  const fetch=useFeed(t,url=>{
    if(url.hostname==='web.ifzq.gtimg.cn')return primary
    secid=url.searchParams.get('secid')
    return secondary
  })
  assert.equal((await loadBars(id)).source,'腾讯财经')
  primary.data[id].qt[id][0]='51'
  assert.equal((await loadBars(id)).source,'东方财富')
  assert.equal(secid,'0.920002')
  secondary.data.market=1
  await assert.rejects(loadBars(id))
  assert.equal(fetch.mock.callCount(),7)
})

test('unadjusted fallback checks ticker, date and prices, preserves shares and excludes research',async t=>{
  const id='bj920002'
  const daily=series().map(([day,open,close,high,low])=>({day,open,close,high,low,volume:'1424316'}))
  const qt=firstSource(id).data[id].qt[id]
  qt[1]='Test'
  qt[5]='12.05'
  let symbol=id, requests=0
  t.mock.method(Date,'now',()=>Date.parse('2026-12-26T00:00:00Z'))
  t.mock.method(globalThis,'fetch',async url=>{
    const {hostname}=new URL(url)
    if(hostname==='quotes.sina.cn'){
      requests++
      return Response.json(daily)
    }
    if(hostname==='qt.gtimg.cn')return new Response('v_'+symbol+'="'+qt.join('~')+'";')
    return new Response(null,{status:503})
  })
  await assert.rejects(loadBars('sz000001'))
  await assert.rejects(loadBars('sh000001'))
  assert.equal(requests,0)
  const bars=await loadBars(id)
  assert.equal(bars.adjusted,false)
  assert.equal(bars.asOf,'2026-12-25')
  assert.equal(bars.change,0)
  assert.equal(bars.volume.at(-1),1424316)
  const result=await requestBars('?id='+id)
  assert.equal(JSON.parse(result.body).adjusted,false)
  symbol='bj920001'
  await assert.rejects(loadBars(id))
  symbol=id
  for(const [key,value] of [[2,'920001'],[3,'12.11'],[5,'12.01'],[30,'20261224161500']]){
    const original=qt[key]
    qt[key]=value
    await assert.rejects(loadBars(id))
    qt[key]=original
  }
})

test('bars endpoint never accepts extra parameters, legacy Beijing IDs or other exchanges',async t=>{
  const fetch=useFeed(t,()=>firstSource('sz000001'))
  for(const invalid of ['', '?id=bj830799','?id=bj929000','?id=sz920002','?id=sh999999','?id=sh689009',
    '?id=sz000001&id=sh600519','?id=sz000001&a=1','?id=sz%3000001','?url=example']) {
    const bad=await requestBars(invalid)
    assert.equal(bad.statusCode,400)
    assert.equal(bad.headers['cache-control'],'no-store')
  }
  const post=await requestBars('?id=sz000001','POST')
  assert.equal(post.statusCode,405)
  assert.equal(post.headers.allow,'GET, HEAD')
  assert.equal(fetch.mock.callCount(),0)
})

test('cached records only contain validated columns and never leak request headers',async t=>{
  const primary=firstSource('sz000001')
  primary.data.sz000001.qfqday[0].push('extra')
  const fetch=useFeed(t,()=>primary)
  const response=await requestBars('?id=sz000001')
  assert.equal(response.statusCode,200)
  assert.equal(response.headers['access-control-allow-origin'],'https://chnoorlee.github.io')
  assert.equal(response.headers['x-finagent-date'],'2026-12-25')
  assert.match(response.headers['vercel-cdn-cache-control'],/s-maxage=120/)
  assert.deepEqual(JSON.parse(response.body),{
    id:'sz000001',name:'平安银行',source:'腾讯财经',previous:12.06,price:12.06,
    rows:series(),stamp:'2026-12-25 16:15:00',partial:false
  })
  assert.equal(fetch.mock.calls[0].arguments[1].headers,undefined)
  const head=await requestBars('?id=sz000001','HEAD')
  assert.deepEqual(head.headers,response.headers)
  assert.equal(head.body,undefined)
  primary.data.sz000001.qt.sz000001[30]='20261225103500'
  Date.now.mock.mockImplementation(()=>Date.parse('2026-12-25T02:36:00Z'))
  const intraday=await requestBars('?id=sz000001')
  assert.equal(JSON.parse(intraday.body).partial,true)
  assert.equal(intraday.headers['vercel-cdn-cache-control'],'public, s-maxage=30')
})

test('a relay request cannot recurse or cache oversized and invalid responses',async t=>{
  useBrowser(t,'finagent-desk.vercel.app')
  t.mock.method(Date,'now',()=>Date.parse('2026-12-26T00:00:00Z'))
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json({...firstSource('sz000001'),other:' '.repeat(262144)}))
  const response=await requestBars('?id=sz000001')
  assert.equal(response.statusCode,503)
  assert.equal(response.headers['cache-control'],'no-store')
  // Two upstream feeds and the two validated closing slots. No relay recursion.
  assert.equal(fetch.mock.callCount(),4)
})

test('Pages prefers the hosted chart and rechecks the ID, close, range and partial flag',async t=>{
  useBrowser(t,'chnoorlee.github.io')
  const browser=await import('../site/market.js?pages')
  const query='?id=sz000001'
  let reply
  const fetch=useFeed(t,url=>{
    if(!reply)return firstSource('sz000001')
    if(url.href==='https://finagent-desk.vercel.app/api/bars'+query)return reply
    throw new Error('upstream unreachable')
  })
  const good=JSON.parse((await requestBars(query)).body)
  reply=good
  const value=await browser.loadBars('sz000001')
  assert.equal(value.source,'腾讯财经')
  assert.equal(value.asOf,good.stamp)
  assert.equal(fetch.mock.callCount(),2)
  const rows=series()
  rows[1][3]='1'
  for(reply of [{...good,id:'sh000001'},{...good,price:2},{...good,rows},{...good,partial:true}]) {
    await assert.rejects(browser.loadBars('sz000001'))
  }
  // The two broken direct routes pause after the second failed attempt.
  assert.equal(fetch.mock.callCount(),10)
})

test('healthy same-origin cache needs no cross-origin requests',async t=>{
  useBrowser(t,'finagent-desk.vercel.app')
  const browser=await import('../site/market.js?origin')
  let retries=0
  const fetch=useFeed(t,url=>{
    if(url.origin!==window.location.origin) {
      retries++
      throw new Error('disconnected')
    }
    assert.equal(url.pathname,'/api/bars')
    return {id:url.searchParams.get('id'),source:'东方财富',name:'示例',rows:series(),previous:12.06,partial:false}
  })
  const market=await browser.loadMarket()
  assert.deepEqual(market.failed,[])
  assert.equal(market.stocks.length,universe.length)
  assert.equal(market.indices.length,benchmarks.length)
  assert.equal(retries,0)
  assert.equal(fetch.mock.callCount(),34+retries)
})

test('respect concurrent rate limits and keep the longer pause on reload',async t=>{
  const calls=[]
  const now=Date.parse('2026-12-26T01:00:00Z')
  t.mock.method(Date,'now',()=>now)
  const store=new Map(), descriptor=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage')
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
    getItem:key=>store.get(key),setItem:(key,val)=>store.set(key,val)
  }})
  t.after(()=>{
    if(descriptor)Object.defineProperty(globalThis,'sessionStorage',descriptor)
    else delete globalThis.sessionStorage
  })
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(new URL(url).hostname)
    return new Response(null,{status:429,headers:{'Retry-After':calls.length%2?'120':'30'}})
  })
  await Promise.all([assert.rejects(loadBars('sh600519')),assert.rejects(loadBars('sz000001'))])
  assert.deepEqual([...store.values()],[String(now+120000),String(now+120000)])
  Date.now.mock.mockImplementation(()=>now+90000)
  const reloaded=await import('../site/market.js?reload')
  await assert.rejects(reloaded.loadBars('sz000001'))
  assert.equal(calls.length,4)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {getFinancials,getFlow} from '../scripts/stock_fundamentals.mjs'
import {validSource} from '../site/evidence.js'

const symbol='920002',name='万达轴承',session='2026-12-25'
const now=Date.parse(session+'T16:15:00+08:00')
const reply=value=>async()=>Response.json(value)
const financialRow={
  SECUCODE:'920002.BJ',SECURITY_CODE:symbol,REPORT_DATE:'2026-09-30 00:00:00',
  NOTICE_DATE:'2026-10-28 00:00:00',CURRENCY:'CNY',TOTALOPERATEREVE:302089026.66,
  PARENTNETPROFIT:55733284.88,TOTALOPERATEREVETZ:12.753395292106,PARENTNETPROFITTZ:16.835300037345
}
const reports=(...rows)=>({success:true,result:{data:rows}})
const finances=(...rows)=>getFinancials(symbol,name,{now,request:reply(reports(...rows))})
const sessionRow=session+',-4752272.0,-4752272.0,0.0,-7.44,43.88'
const flowData={code:symbol,market:0,klines:[sessionRow]}
const quote={now,session,price:43.88,amount:63895999,change:43.88/46.7-1}
const flow=(params={},data=flowData)=>getFlow(symbol,name,{...quote,request:reply({rc:0,data}),...params})

test('Quarterly data uses exchange-qualified identity, cumulative CNY figures and percentage points',async()=>{
  const hosts=[]
  const result=await getFinancials(symbol,name,{now,request:async(url,options)=>{
    const {hostname,searchParams}=new URL(url)
    hosts.push(hostname)
    assert.equal(searchParams.get('filter'),'(SECUCODE="920002.BJ")')
    assert.equal(searchParams.get('reportName'),'RPT_F10_FINANCE_MAINFINADATA')
    assert.equal(options.redirect,'error')
    if(hosts.length===1)return new Response('',{status:503})
    return Response.json(reports({...financialRow,REPORT_DATE:'2026-06-30'},financialRow))
  }})
  assert.deepEqual(hosts,['datacenter-web.eastmoney.com','datacenter.eastmoney.com'])
  assert.deepEqual(result,{period:'2026-09-30',date:'2026-10-28',revenue:302089026.66,profit:55733284.88,
    revenueYoY:12.753395292106,profitYoY:16.835300037345,source:'东方财富',
    url:'https://emweb.eastmoney.com/PC_HSF10/FinanceAnalysis/Index?type=web&code=BJ920002'})
  assert.ok(validSource('financials',result,session,now))
})

test('Only available reports are eligible. A missing metric never becomes zero or an unsupported YoY claim',async()=>{
  const later={...financialRow,NOTICE_DATE:'2026-12-26'}
  const partial={...financialRow,REPORT_DATE:'2026-06-30',NOTICE_DATE:'2026-08-03',
    TOTALOPERATEREVE:null,PARENTNETPROFIT:0,PARENTNETPROFITTZ:'-'}
  const result=await finances(later,partial)
  assert.equal(result.period,'2026-06-30')
  assert.deepEqual([result.revenue,result.profit,result.revenueYoY,result.profitYoY],[null,0,null,null])
  assert.equal((await getFinancials(symbol,name,{request:reply(reports(later)),
    now:Date.parse('2026-12-25T16:01:00Z')})).date,'2026-12-26')
  assert.equal(await finances(financialRow,financialRow),null)
  for(const bad of [{NOTICE_DATE:'2026-12-26'},{NOTICE_DATE:'2026-11-31'},{NOTICE_DATE:'2026-06-30'},
    {REPORT_DATE:'2026-05-01'},{REPORT_DATE:'2025-09-30'},{SECUCODE:'920002.SH'},
    {SECURITY_CODE:'000001'},{CURRENCY:'USD'},{TOTALOPERATEREVE:'',PARENTNETPROFIT:null}]){
    assert.equal(await finances({...financialRow,...bad}),null)
  }
})

test('Order flow requires the matching security and session. CNY sign, component totals and share of turnover agree',async()=>{
  const result=await flow()
  assert.deepEqual(result,{date:session,net:-4752272,pct:-7.44,source:'东方财富',
    url:'https://data.eastmoney.com/zjlx/920002.html'})
  assert.ok(validSource('flow',result,session,now))
  for(const change of [{code:'000001'},{market:1},{klines:[sessionRow,sessionRow]},
    ...['2026-12-24,-1,-1,0,-1,43.88',session+',-4752272.0,-4752272.0,0.0,7.44,43.88',
      session+',-4752272.0,0,0,-7.44,43.88',session+',,0,0,0,43.88',session+',1,1,0,0,0',
      session+',-4752272.0,-4752272.0,0.0,-74.4,43.88'].map(s=>({klines:[s]}))]){
    assert.equal(await flow({},{...flowData,...change}),null)
  }
  assert.equal(await flow({price:43.89}),null)
  assert.equal(await flow({amount:63500}),null)
  assert.equal((await flow({},{...flowData,klines:[session+',0,0,0,-,43.88']})).pct,null)
})

test('Retry the alternate Eastmoney endpoint with the correct exchange and ordered fields',async()=>{
  for(const [code,market] of [['000582',0],['601288',1],['920002',0]]){
    const hosts=[]
    const result=await getFlow(code,'',{now,session,request:async url=>{
      const {hostname,searchParams}=new URL(url)
      hosts.push(hostname)
      assert.equal(searchParams.get('secid'),market+'.'+code)
      assert.equal(searchParams.get('fields2'),'f51,f52,f55,f56,f57,f62')
      if(hosts.length===1)throw Error('offline')
      return Response.json({rc:0,data:{code,market,klines:[session+',3,1,2,5.00,4.00']}})
    }})
    assert.deepEqual(hosts,['push2his.eastmoney.com','push2.eastmoney.com'])
    assert.equal(result.net,3)
    assert.equal(result.pct,5)
  }
})

test('one slow origin does not block a verified backup, and a quick origin needs no backup',async()=>{
  let count=0
  const data={rc:0,data:flowData}
  const fast=await flow({request:async()=>{count++;return Response.json(data)}})
  assert.equal(fast.net,-4752272)
  assert.equal(count,1)
  const slow=await flow({request:async url=>{
    count++
    if(new URL(url).hostname==='push2his.eastmoney.com')return new Promise(()=>{})
    return Response.json(data)
  }})
  assert.deepEqual(slow,fast)
  assert.equal(count,3)
})

test('Sina fallback confirms the requested ticker through independent close, return and turnover checks',async()=>{
  const row={opendate:session,trade:'7.6900',changeratio:'0.0212483',r0_net:'92477263.4000',r0_ratio:'0.04199166'}
  const read=(patch={})=>getFlow('601288','农业银行',{now,session,price:7.69,change:7.69/7.53-1,amount:2202276988,
    request:async url=>url.startsWith('https://vip.stock.finance.sina.com.cn/')&&new URL(url).searchParams.get('daima')==='sh601288'
      ?Response.json([{...row,...patch}]):new Response('bad feed')})
  const result=await read()
  assert.deepEqual(result,{date:session,net:92477263.4,pct:4.199166,source:'新浪财经',
    url:'https://vip.stock.finance.sina.com.cn/moneyflow/#!ssfx!sh601288'})
  assert.ok(validSource('flow',result,session,now))
  for(const patch of [{opendate:'2026-12-24'},{trade:'7.70'},{changeratio:'0.02'},{r0_net:'9247.72634'},{r0_ratio:'0'}]){
    assert.equal(await read(patch),null)
  }
})

test('Invalid symbols, invalid sessions and a still-open session avoid upstream requests',async()=>{
  let count=0
  const request=async()=>{count++;throw Error('Unexpected')}
  assert.equal(await getFinancials('920002&code=000001',name,{request,now}),null)
  assert.equal(await getFlow(920002,name,{request,now,session}),null)
  assert.equal(await flow({request,now:Date.parse(session+'T14:59:59+08:00')}),null)
  for(const bad of ['2026-12-20','2026-12-32','2026-12-28',undefined]){
    assert.equal(await flow({request,session:bad}),null)
  }
  assert.equal(count,0)
})

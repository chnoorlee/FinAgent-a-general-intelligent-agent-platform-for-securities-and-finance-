import {stockCode,ticker} from '../site/quotes.js'
import {readSource} from './source_http.mjs'

const em='东方财富'
const origin='https://data.eastmoney.com/'
const isSymbol=s=>typeof s==='string'&&stockCode.test(s)
const decimal=x=>typeof x==='string'&&/^-?\d+(?:\.\d+)?$/.test(x)?Number(x):NaN
const metric=x=>Number.isFinite(x)&&Math.abs(x)<1e16?x:null

function day(value){
  if(typeof value!=='string'||!/^20\d\d-\d\d-\d\d(?: 00:00:00)?$/.test(value))return null
  const date=value.slice(0,10)
  return Number.isFinite(Date.parse(date))&&new Date(date).toISOString().startsWith(date)?date:null
}

async function json(url,request,timeout,Referer=origin){
  try{return JSON.parse(await readSource(url,{request,timeout,headers:{Referer}}))}
  catch{return null}
}

export async function getFinancials(symbol,_name,{request=fetch,now=Date.now()}={}){
  if(!isSymbol(symbol)||!Number.isFinite(now))return null
  const code=ticker(symbol).toUpperCase(),sec=symbol+'.'+code.slice(0,2)
  const today=new Date(now+8*3600000).toISOString().slice(0,10)
  // Main financial indicators are cumulative through REPORT_DATE. The separate
  // NOTICE_DATE gate prevents an unpublished period from entering the prompt.
  const query=new URLSearchParams({
    reportName:'RPT_F10_FINANCE_MAINFINADATA',filter:'(SECUCODE="'+sec+'")',
    columns:'SECUCODE,SECURITY_CODE,REPORT_DATE,NOTICE_DATE,CURRENCY,TOTALOPERATEREVE,PARENTNETPROFIT,TOTALOPERATEREVETZ,PARENTNETPROFITTZ',
    source:'WEB',client:'WEB',pageNumber:'1',pageSize:'4',sortColumns:'REPORT_DATE',sortTypes:'-1'
  })
  for(const host of ['datacenter-web','datacenter']){
    const feed=await json('https://'+host+'.eastmoney.com/api/data/v1/get?'+query,request,2900)
    const rows=feed?.result?.data
    if(feed?.success!==true||!Array.isArray(rows)||rows.length>4)continue
    const reports=[]
    for(const row of rows){
      if(row?.SECUCODE!==sec||row.SECURITY_CODE!==symbol||row.CURRENCY!=='CNY')continue
      const period=day(row.REPORT_DATE),date=day(row.NOTICE_DATE)
      if(!period||!date||!/(?:03-31|06-30|09-30|12-31)$/.test(period)||period>date||date>today)continue
      // Older data or an empty row must not be presented as a current report.
      if(now-Date.parse(period)>240*86400000)continue
      const revenue=metric(row.TOTALOPERATEREVE),profit=metric(row.PARENTNETPROFIT)
      reports.push({period,date,revenue,profit,
        revenueYoY:revenue===null?null:metric(row.TOTALOPERATEREVETZ),
        profitYoY:profit===null?null:metric(row.PARENTNETPROFITTZ),source:em,
        url:'https://emweb.eastmoney.com/PC_HSF10/FinanceAnalysis/Index?type=web&code='+code})
    }
    reports.sort((a,b)=>b.period.localeCompare(a.period)||b.date.localeCompare(a.date))
    const [latest,next]=reports
    if(!latest||latest.revenue===null&&latest.profit===null)continue
    if(next?.period===latest.period&&next.date===latest.date)return null
    return latest
  }
  return null
}

function eastmoneyFlow(feed,symbol,market,{session,price,amount}){
  const data=feed?.data
  if(feed?.rc!==0||data?.code!==symbol||data.market!==market||
     !Array.isArray(data.klines)||data.klines.length>2)return null
  const rows=data.klines.filter(r=>typeof r==='string'&&r.startsWith(session+','))
  if(rows.length!==1)return null
  // f52 is signed CNY. Reconcile it with large + extra-large orders before
  // accepting the percentage (f57, already in percentage points) and close.
  const fields=rows[0].split(',')
  if(fields.length!==6)return null
  const [net,large,extra,pct,close]=fields.slice(1).map(decimal)
  if(![net,large,extra,close].every(Number.isFinite)||close<=0||Math.max(Math.abs(net),Math.abs(large),Math.abs(extra))>1e14||
     Math.abs(net-large-extra)>Math.max(1,(Math.abs(large)+Math.abs(extra))*1e-6))return null
  if(price!==undefined&&price!==close)return null
  if(fields[4]!=='-'&&(!Number.isFinite(pct)||Math.abs(pct)>100||pct*net<0||net===0&&pct!==0))return null
  if(amount!==undefined&&(!Number.isFinite(amount)||amount<=0||Math.abs(net)>amount||
     Number.isFinite(pct)&&Math.abs(net/amount*100-pct)>0.025))return null
  return {date:session,net,pct:metric(pct),source:em,url:origin+'zjlx/'+symbol+'.html'}
}

async function sinaFlow(symbol,{request,session,price,amount,change}){
  // This endpoint does not echo the code. Require independent confirmation
  // of close, return and turnover, and never combine providers' order buckets.
  if(![price,amount,change].every(Number.isFinite)||price<=0||amount<=0)return null
  const host='https://vip.stock.finance.sina.com.cn/',id=ticker(symbol)
  const query=new URLSearchParams({daima:id,num:'2',page:'1',sort:'opendate',asc:'0'})
  const rows=await json(host+'quotes_service/api/json_v2.php/MoneyFlow.ssl_qsfx_zjlrqs?'+query,
    request,1800,host+'moneyflow/')
  if(!Array.isArray(rows)||rows.length>2)return null
  const matched=rows.filter(r=>r?.opendate===session)
  if(matched.length!==1)return null
  const row=matched[0],net=decimal(row.r0_net),ratio=decimal(row.r0_ratio),move=decimal(row.changeratio)
  if(![net,ratio,move].every(Number.isFinite)||decimal(row.trade)!==price||
     Math.abs(change-move)>1e-6||Math.abs(ratio)>1||Math.abs(net)>amount||
     ratio===0||Math.abs(net/ratio/amount-1)>0.0005)return null
  return {date:session,net,pct:Number((ratio*100).toFixed(6)),source:'新浪财经',url:host+'moneyflow/#!ssfx!'+id}
}

export async function getFlow(symbol,_name,{request=fetch,now=Date.now(),session,price,amount,change}={}){
  if(!isSymbol(symbol)||!session||day(session)!==session||!Number.isFinite(now)||
    ![1,2,3,4,5].includes(new Date(session).getUTCDay())||now<Date.parse(session+'T15:00:00+08:00'))return null
  const market=symbol.startsWith('6')?1:0
  const query=new URLSearchParams({secid:market+'.'+symbol,klt:'101',lmt:'2',
    fields1:'f1,f2,f3,f7',fields2:'f51,f52,f55,f56,f57,f62'})
  // Give each endpoint enough time for a cross-region round trip, while
  // keeping the final independent provider inside the overall time budget.
  async function read(host,timeout){
    const feed=await json('https://'+host+'.eastmoney.com/api/qt/stock/fflow/daykline/get?'+query,request,timeout)
    return eastmoneyFlow(feed,symbol,market,{session,price,amount})
  }
  const primary=read('push2his',3500)
  let timer
  const first=await Promise.race([primary,new Promise(resolve=>{timer=setTimeout(resolve,1100)})])
  clearTimeout(timer)
  if(first)return first
  const verified=async task=>{
    const result=await task
    if(!result)throw Error('Unverified flow')
    return result
  }
  const result=await Promise.any([verified(primary),verified(read('push2',3100))]).catch(()=>null)
  if(result)return result
  return sinaFlow(symbol,{request,session,price,amount,change})
}

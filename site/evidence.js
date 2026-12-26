// This contract is shared by the data adapters' consumer and the public renderer.
const newsHosts=['finance.eastmoney.com','stock.eastmoney.com','bank.eastmoney.com',
  'insurance.eastmoney.com','fund.eastmoney.com','finance.sina.com.cn','cj.sina.cn']
const hosts={
  news:newsHosts,announcements:['data.eastmoney.com','vip.stock.finance.sina.com.cn'],
  financials:['emweb.eastmoney.com'],flow:['data.eastmoney.com','vip.stock.finance.sina.com.cn']
}
const day=86400000
export const evidenceTTL=5*60000
export const beijing=ms=>new Date(ms+8*3600000).toISOString().slice(0,16).replace('T',' ')
const plain=(v,n)=>typeof v==='string'&&v.trim().length>0&&v.length<=n&&!/[<>\p{Cc}\p{Cf}]/u.test(v)
const dated=v=>typeof v==='string'&&/^20\d\d-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v))&&
  new Date(v).toISOString().slice(0,10)===v
const metric=x=>Number.isFinite(x)&&Math.abs(x)<1e17
function allowed(url,list){
  if(!plain(url,480)||!/^(https:\/\/)[^\\\s]+$/.test(url))return false
  try{
    const u=new URL(url)
    return list.includes(u.hostname)&&!u.username&&!u.password&&!u.port
  }catch{return false}
}
export function validSource(kind,x,session,at){
  if(!x||!plain(x.source,24)||!dated(x.date)||!allowed(x.url,hosts[kind]))return false
  const stamp=beijing(at)
  if(x.date>stamp.slice(0,10))return false
  if(kind==='financials')return dated(x.period)&&x.period<=x.date&&
    /-(03-31|06-30|09-30|12-31)$/.test(x.period)&&
    [x.revenue,x.profit].some(metric)&&[x.revenue,x.profit,x.revenueYoY,x.profitYoY].every(v=>v===null||metric(v))
  if(kind==='flow')return x.date===session&&metric(x.net)&&(x.pct==null||Number.isFinite(x.pct)&&Math.abs(x.pct)<=100)
  return plain(x.title,80)&&Date.parse(stamp.slice(0,10))-Date.parse(x.date)<=(kind==='news'?90:180)*day&&
    (x.time==null||typeof x.time==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(x.time)&&x.date+' '+x.time<=stamp)
}
export function validEvidence(e,session,now=Date.now()){
  if(!Number.isSafeInteger(e?.checkedAt)||e.checkedAt<Date.parse(session+'T15:00:00+08:00')||e.checkedAt>now+300000)return false
  return ['news','announcements'].every(k=>Array.isArray(e[k])&&e[k].length<=3&&
    e[k].every(v=>validSource(k,v,session,e.checkedAt)))&&
    ['financials','flow'].every(k=>e[k]===null||validSource(k,e[k],session,e.checkedAt))
}
export function coverage(e){
  return [e.news.length,e.announcements.length,e.financials,e.flow].filter(Boolean).length
}

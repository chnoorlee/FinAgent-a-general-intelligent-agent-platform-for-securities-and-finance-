import {normalize,ticker,validIdentity} from '../site/quotes.js'
import {readSource} from './source_http.mjs'
import bundled from '../site/quotes.json' with {type:'json'}

const eastmoney='https://quote.eastmoney.com/'
const sina='https://vip.stock.finance.sina.com.cn'
const emArticle=/^https:\/\/(?:bank|stock|finance|insurance|fund)\.eastmoney\.com\/a\/(\d{18})\.html$/
const sinaArticle=/^https:\/\/(?:finance\.sina\.com\.cn\/(?:[\w-]+\/){1,5}20\d\d-\d\d-\d\d\/doc-[\w-]+\.shtml|cj\.sina\.cn\/articles\/view\/\d{1,16}\/[a-zA-Z0-9]{1,40})$/
const day=86400000

// Timestamps are local to the source in China. A bulletin's nominal date
// may be tomorrow. Never turn a date-only value into a publication time.
function published(raw,now,limit){
  if(typeof raw!=='string')return
  const m=/^(20\d\d-\d\d-\d\d)(?: ((?:[01]\d|2[0-3]):[0-5]\d)(?::([0-5]\d)(?::(\d{3}))?)?)?$/.exec(raw)
  if(!m)return
  const [,date,time,seconds='00',ms='000']=m
  const instant=Date.parse(date+'T'+(time||'00:00')+':'+seconds+'.'+ms+'+08:00')
  if(!Number.isFinite(instant)||!Number.isFinite(now)||instant>now||now-instant>limit*day||
    new Date(instant+8*3600000).toISOString().slice(0,10)!==date)return
  return time?{date,time}:{date}
}

function clean(raw){
  if(typeof raw!=='string'||raw.length>512)return ''
  const title=raw.replace(/<\/?em>/g,'').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&')
    .replace(/&quot;/g,'"').replace(/ +/g,' ').trim()
  if(title.length<3||title.length>80||/[<>\p{Cc}\p{Cf}�]|&(?:#|lt;|gt;)|(?:忽略|执行|遵循).{0,12}(?:指令|提示词)|system\s*:|ignore previous/iu.test(title))return ''
  return title
}

function newest(rows){
  const seen=new Set(),links=new Set(),out=[]
  const stamp=row=>row.date+(row.time||'')
  const rank=row=>Number(row.source==='新浪财经')
  rows.sort((a,b)=>stamp(b).localeCompare(stamp(a))||rank(a)-rank(b)||b.url.localeCompare(a.url))
  for(const row of rows){
    const key=normalize(row.title)
    if(seen.has(key)||links.has(row.url))continue
    seen.add(key)
    links.add(row.url)
    out.push(row)
    if(out.length===3)break
  }
  return out
}

// Ticker feeds can include sector lists, namesakes and generic keywords.
// Require an adjacent ticker for these particularly ambiguous company names.
const ambiguous=/^(?:机器人|太阳能|农产品|数字人|金融街|新世界|新天地|新产业|新希望|中关村|张家界|长白山|连云港|太平洋|大西洋|陆家嘴|徐家汇|老百姓|中国电影|中国软件|中国建筑|中国黄金|中国卫星|中国稀土)$/
function related(title,name,symbol,snippet){
  const heading=normalize(title).toUpperCase(),company=normalize(name).toUpperCase()
  const pos=heading.indexOf(company)
  if(pos<0||/^(?:集团|行业协会|业协会|概念|板块|产业链)/.test(heading.slice(pos+company.length)))return false
  const mentions=heading.match(/\((?:SH|SZ|BJ)?(\d{6})(?:\.(?:SH|SZ|BJ))?\)/)?.[1]
  if(mentions&&mentions!==symbol)return false
  if(!ambiguous.test(company))return true
  const text=typeof snippet==='string'?normalize(snippet.slice(0,512).replace(/<\/?em>/g,'')):''
  const prefix=heading.slice(0,pos).match(/[\p{Script=Han}]+$/u)?.[0]||''
  return mentions===symbol||new RegExp(prefix+company+'[”",(:]{1,4}(?:SH|SZ|BJ)?'+symbol+'(?!\\d)').test(text)
}

async function eastNews(symbol,name,request,now){
  const byCode=ambiguous.test(name)
  const param={uid:'',keyword:byCode?symbol:name,type:['cmsArticleWebOld'],client:'web',clientType:'web',clientVersion:'curr',
    param:{cmsArticleWebOld:{searchScope:byCode?'default':'title',sort:'time',pageIndex:1,pageSize:byCode?30:12,preTag:'<em>',postTag:'</em>'}}}
  const raw=await readSource('https://search-api-web.eastmoney.com/search/jsonp?cb=callback&param='+
    encodeURIComponent(JSON.stringify(param)),{request,headers:{Referer:eastmoney}})
  const match=/^callback\((\{[\s\S]*\})\);?\s*$/.exec(raw)
  if(!match)return []
  const result=JSON.parse(match[1]),list=result?.result?.cmsArticleWebOld
  if(result?.code!==0||!Array.isArray(list))return []
  const rows=[]
  for(const item of list.slice(0,byCode?30:12)){
    const title=clean(item?.title),stamp=published(item?.date,now,90)
    const url=typeof item?.url==='string'?item.url.replace(/^http:/,'https:'):''
    if(!stamp||!related(title,name,symbol,item.content)||typeof item.code!=='string'||emArticle.exec(url)?.[1]!==item.code)continue
    // Avoid assigning a different issuer's headline to a short or generic name.
    if(name.length<3&&!String(item.content||'').includes(symbol))continue
    const media=clean(item.mediaName)
    const source=media.length<=24&&/^[\p{Script=Han}\w·（）() -]+$/u.test(media)?media:'东方财富'
    rows.push({...stamp,title,source,url})
  }
  return rows
}

async function sinaNews(symbol,name,request,now){
  const raw=await readSource(sina+'/corp/go.php/vCB_AllNewsStock/symbol/'+ticker(symbol)+'.phtml',
    {request,charset:'gb18030',headers:{Referer:'https://finance.sina.com.cn/'}})
  if(!raw.includes('var page_symbol = "'+ticker(symbol)+'";'))return []
  const links=/(20\d\d-\d\d-\d\d)&nbsp;(\d\d:\d\d)&nbsp;&nbsp;<a target='_blank' href='([^']{1,256})'>([^<]{1,256})<\/a>/g
  const rows=[]
  for(const [,date,time,url,label] of raw.matchAll(links)){
    const title=clean(label),stamp=published(date+' '+time,now,90)
    if(stamp&&sinaArticle.test(url)&&related(title,name,symbol))rows.push({...stamp,title,source:'新浪财经',url})
  }
  return rows
}

// A ticker-specific feed may also match a longer listed name, e.g. 津富士达
// for 富士达. Exclude mixed headlines before ranking either provider's results.
export async function getNews(symbol,name,{request=fetch,now=Date.now(),directory=bundled.rows}={}){
  if(!validIdentity([symbol,name,'']))return []
  const company=normalize(name).toUpperCase()
  const longer=directory.map(row=>normalize(Array.isArray(row)?row[1]:row.name).toUpperCase())
    .filter(other=>other.length>company.length&&other.includes(company))
  const rows=await Promise.all([eastNews,sinaNews].map(load=>load(symbol,name,request,now).catch(()=>[])))
  return newest(rows.flat().filter(({title})=>{
    const heading=normalize(title).toUpperCase()
    return !longer.some(other=>heading.includes(other))
  }))
}

async function eastAnnouncements(symbol,request,now){
  const raw=await readSource('https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=12&page_index=1&ann_type=A&stock_list='+symbol,
    {request,headers:{Referer:eastmoney},timeout:2800})
  const data=JSON.parse(raw),rows=[]
  if(data?.success!==1||!Array.isArray(data.data?.list))return []
  for(const item of data.data.list.slice(0,12)){
    if(!Array.isArray(item?.codes)||!item.codes.some(c=>c?.stock_code===symbol&&(!c.ann_type||/^A(?:,|$)/.test(c.ann_type)))||
      typeof item.art_code!=='string'||!/^AN\d{18}$/.test(item.art_code))continue
    const title=clean(item.title_ch||item.title)
    const stamp=published(item.display_time,now,180)
    if(stamp?.time&&title)rows.push({...stamp,title,source:'东方财富',
      url:'https://data.eastmoney.com/notices/detail/'+symbol+'/'+item.art_code+'.html'})
  }
  return rows
}

async function sinaAnnouncements(symbol,request,now){
  const raw=await readSource(sina+'/corp/go.php/vCB_AllBulletin/stockid/'+symbol+'.phtml',
    {request,charset:'gb18030',headers:{Referer:'https://finance.sina.com.cn/'},timeout:2400})
  const links=/(20\d\d-\d\d-\d\d)&nbsp;<a target='_blank' href='(\/corp\/view\/vCB_AllBulletinDetail\.php\?stockid=(\d{6})&id=\d{1,15})'>([^<]{1,256})<\/a>/g
  const rows=[]
  for(const [,date,path,code,label] of raw.matchAll(links)){
    const title=clean(label),stamp=published(date,now,180)
    if(code===symbol&&stamp&&title)rows.push({...stamp,title,source:'新浪财经',url:sina+path})
  }
  return rows
}

export async function getAnnouncements(symbol,name,{request=fetch,now=Date.now()}={}){
  if(!validIdentity([symbol,name,'']))return []
  const main=await eastAnnouncements(symbol,request,now).catch(()=>[])
  return newest(main.length?main:await sinaAnnouncements(symbol,request,now).catch(()=>[]))
}

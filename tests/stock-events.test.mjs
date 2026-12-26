import {test} from 'node:test'
import assert from 'node:assert/strict'
import {getNews,getAnnouncements} from '../scripts/stock_events.mjs'

const now=Date.parse('2026-12-26T10:30:00+08:00')
const symbol='601288',name='农业银行'
const news=(suffix,fields={})=>{
  const code='20261225396444082'+suffix
  return {code,title:'<em>农业银行</em>动态'+suffix,date:'2026-12-25 18:24:00',mediaName:'财中社',
    url:'https://bank.eastmoney.com/a/'+code+'.html',...fields}
}
const search=items=>'callback('+JSON.stringify({code:0,result:{cmsArticleWebOld:items}})+')'
const notice=(suffix,fields={})=>({codes:[{stock_code:symbol}],art_code:'AN20261225183314694'+suffix,
  title:'农业银行公告'+suffix,display_time:'2026-12-25 18:18:51:623',notice_date:'2026-12-26 00:00:00',...fields})
const notices=list=>JSON.stringify({success:1,data:{list}})
function fixture(primary,backup=''){
  const calls=[]
  return {now,calls,request:async(url,options)=>{
    calls.push([url,options])
    return new Response(url.includes('.eastmoney.com/')?primary:backup)
  }}
}

test('Only validated symbols can trigger source requests, including Beijing listings',async()=>{
  const opt=fixture('')
  for(const load of [getNews,getAnnouncements]){
    for(const pair of [['601288&x=2',name],['600000','<html>'],[601288,name],['000000',name]])
      assert.deepEqual(await load(...pair,opt),[])
  }
  assert.equal(opt.calls.length,0)
  await getNews('920002','万达轴承',opt)
  assert.ok(opt.calls.some(([url])=>url.endsWith('bj920002.phtml')))
  for(const [url,options] of opt.calls){
    assert.equal(new URL(url).protocol,'https:')
    assert.equal(options.redirect,'error')
    assert.equal(options.credentials,'omit')
    assert.ok(options.signal instanceof AbortSignal)
  }
})

test('News requires a matching headline, exact trusted article URL, verified time and bounded plain text',async()=>{
  const opt=fixture(search([
    news(1,{title:'银行板块行业快评',content:'农业银行（601288）'}),
    news(2,{title:'农业银行(000001)行业快评'}),
    news(3,{url:'https://stock.eastmoney.com.evil.example/a/202612253964440823.html'}),
    news(4,{url:news(5).url}),
    news(5,{title:'农业银行<script>alert(1)</script>'}),
    news(6,{date:'2026-02-30 11:24:00'}),
    news(7,{date:'2026-12-26 10:30:01'}),
    news(8,{date:'2026-09-25 08:00:00'}),
    news(9,{title:'农业银行\u202E回购'}),
    news(0,{url:news(0).url.replace('https:','http:')})
  ]))
  assert.deepEqual(await getNews(symbol,name,opt),[
    {title:'农业银行动态0',source:'财中社',date:'2026-12-25',time:'18:24',url:news(0).url}
  ])
})

test('Related stories with ambiguous names need issuer-level confirmation',async()=>{
  const opt=fixture(search([
    news(1,{title:'人形机器人下线',content:'相关公司有新松机器人（300024.SZ）'}),
    news(2,{title:'机器人产业链上涨'}),
    news(3,{title:'新松机器人前三季度增收不增利',content:'以下简称“新松机器人”，<em>300024</em>.SZ'}),
    news(4,{title:'机器人动态',content:'机器人（3000241）'})
  ]))
  const rows=await getNews('300024','机器人',opt)
  assert.deepEqual(rows.map(x=>x.url),[news(3).url])
})

test('Newest three distinct stories are stable across same-minute feed reorder and deduplication',async()=>{
  const items=[news(1),news(2),news(3),news(4,{date:'2026-12-26 10:29:01'}),news(5,{title:'农业银行动态4'})]
  const use=list=>getNews(symbol,name,fixture(search(list)))
  const rows=await use(items)
  assert.deepEqual(rows.map(x=>x.title),['农业银行动态4','农业银行动态3','农业银行动态2'])
  assert.deepEqual(await use(items.reverse()),rows)
})

test('Never execute JSONP, and bind the Sina document to the requested exchange and company',async()=>{
  const html='var page_symbol = "sz000001";'+
    "2026-12-25&nbsp;09:45&nbsp;&nbsp;<a target='_blank' href='https://finance.sina.com.cn/jjxw/2026-12-25/doc-test.shtml'>ABC NEWS</a>"
  const invalid=search([news(1)])+';throw Error()'
  const rows=await getNews('000001','ABC',fixture(invalid,html))
  assert.equal(rows.length,1)
  assert.equal(rows[0].source,'新浪财经')
  assert.equal(rows[0].time,'09:45')
  assert.deepEqual(await getNews('000002','ABC',fixture(invalid,html)),[])
  assert.deepEqual(await getNews('000001','ABC',fixture(invalid,html.replace('finance.sina.com.cn','evil.com'))),[])
})

test('Announcement timestamps are platform display times without manufacturing midnight from notice dates',async()=>{
  const opt=fixture(notices([
    notice(1,{codes:[{stock_code:'000001'}]}),
    notice(2,{art_code:'../../evil'}),
    notice(3,{display_time:'2026-12-27 18:18:51:623'}),
    notice(4,{display_time:'2026-12-25'}),
    notice(5,{display_time:'2025-12-25 18:18:51:623'}),
    notice(6)
  ]))
  const rows=await getAnnouncements(symbol,name,opt)
  assert.deepEqual(rows,[{title:'农业银行公告6',date:'2026-12-25',time:'18:18',source:'东方财富',
    url:'https://data.eastmoney.com/notices/detail/601288/AN202612251833146946.html'}])
  assert.equal(opt.calls.length,1)
})

test('Date-only announcement fallback verifies the ticker and never returns a fake time',async()=>{
  const html=code=>"2026-12-26&nbsp;<a target='_blank' href='/corp/view/vCB_AllBulletinDetail.php?stockid="+code+"&id=12783755'>ABC NOTICE</a>"
  const rows=await getAnnouncements(symbol,name,fixture('unavailable',html('000001')+html(symbol)))
  assert.deepEqual(rows,[{title:'ABC NOTICE',date:'2026-12-26',source:'新浪财经',
    url:'https://vip.stock.finance.sina.com.cn/corp/view/vCB_AllBulletinDetail.php?stockid=601288&id=12783755'}])
})

test('Unavailable sources fail closed without simulated news or provider errors',async()=>{
  for(const load of [getNews,getAnnouncements]){
    assert.deepEqual(await load(symbol,name,{request:async()=>{throw Error('sensitive details')}}),[])
    assert.deepEqual(await load(symbol,name,fixture('x'.repeat(512*1024+1))),[])
  }
})

test('Stock-name substrings do not link distinct issuers on either side of a collision',async()=>{
  for(const [first,short,second,long] of [
    ['920640','富士达','603468','津富士达'],
    ['000669','ST金鸿','603922','ST金鸿顺'],
    ['000789','万年青','301111','粤万年青']
  ]){
    const directory=[{symbol:first,name:short},{symbol:second,name:long}]
    const opt={...fixture(search([
      news(4,{title:long+'：股东大会决议'}),
      news(3,{title:'公司公告 | '+long.replace(short,' <em>'+short+'</em> ')+'董事变动'}),
      news(2,{title:short+'：公司章程修订'})
    ])),directory}
    const rows=await getNews(first,short,opt)
    assert.deepEqual(rows.map(x=>x.url),[news(2).url])
    const own=await getNews(second,long,opt)
    assert.deepEqual(own.map(x=>x.url),[news(4).url,news(3).url])
  }
})

test('Sina stock-specific headlines also exclude longer names from the current directory',async()=>{
  const link=(id,title)=>"2026-12-25&nbsp;09:45&nbsp;&nbsp;<a target='_blank' href='https://finance.sina.com.cn/jjxw/2026-12-25/doc-"+id+".shtml'>"+title+"</a>"
  const html='var page_symbol = "sz000001";'+link('a','ZABC news')+link('b','ABC news')
  const rows=await getNews('000001','ABC',{...fixture('',html),directory:[['000001','ABC'],['000002','ZABC']]})
  assert.deepEqual(rows.map(x=>x.title),['ABC news'])
})

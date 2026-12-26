import test from 'node:test'
import assert from 'node:assert/strict'
import {screenRows,periodData,stockCSV} from '../site/lab.js'
import {quoteBoard} from '../site/quotes.js'
import pack from '../site/quotes.json' with {type:'json'}

// Input extremes exercise filter boundaries only. They never feed the deployed site.
const base=quoteBoard(pack).rows.filter(s=>s.price!=null).map((s,i)=>({
  ...s,score:80,m20:.03,m60:-.01,vol:.02,dd:.1,vr:1.5,rank:i+1
}))
const select=(filters={},rows=base,fav=new Set())=>screenRows(rows,{
  query:'',market:'all',scope:'all',score:'0',momentum:'any',vol:'',dd:'',vr:'0',reason:'',key:'score',dir:-1,...filters
},fav)

test('all exchanges, boards and pinyin search are independent of page size',()=>{
  assert.ok(base.length>5000)
  assert.equal(select().length,base.length)
  for(const market of ['sh','sz','bj']) {
    const rows=select({market})
    assert.equal(rows.length,base.filter(s=>s.exchange===market).length)
    assert.ok(rows.length>50)
  }
  for(const [market,label] of [['science','科创板'],['growth','创业板']]){
    assert.deepEqual(select({market}),base.filter(s=>s.board===label))
  }
  const item=base.find(s=>s.letters.length>2&&s.exchange==='bj')
  for(const query of [item.name,item.symbol,item.letters.toUpperCase(),item.id.toUpperCase()]){
    assert.ok(select({query,market:'bj'}).includes(item))
  }
  assert.equal(select({query:' '+item.id,market:'sh'}).length,0)
})

test('factor limits include equality, combine with watchlist and keep original ranks',()=>{
  const [a,b,c]=base.slice(-3)
  const rows=[a,{...b,score:81,m60:.01},{...c,score:82,dd:.11}]
  assert.deepEqual(select({scope:'star',score:'80',dd:'.1',vol:'.02',vr:'1.5',momentum:'short'},rows,new Set(rows.map(s=>s.symbol))),[rows[1],a])
  assert.deepEqual(select({momentum:'both'},rows),[rows[1]])
  assert.deepEqual(select({score:'81',key:'score',dir:1},rows),rows.slice(1))
  assert.deepEqual(select({vol:'.01'},rows),[])
  assert.deepEqual(select({price:'10'},rows),rows.filter(s=>s.price<=10).sort((a,b)=>b.score-a.score))
  assert.deepEqual(select({vr:'2'},rows),[])
  assert.deepEqual(select({scope:'star'},rows),[])
})

test('unscored names stay searchable without manufactured factors or scores',()=>{
  const rows=base.slice(0,2).map(({id,name,match,symbol,board},i)=>({id,name,match,symbol,board,reason:i?'无成交':'历史不足 61 日'}))
  const out=select({scope:'missing',key:'symbol',reason:'无成交',score:99},rows)
  assert.deepEqual(out,[rows[1]])
  const csv=stockCSV(out,pack.date)
  assert.match(csv,/未评分原因/)
  assert.match(csv,/无成交/)
  assert.doesNotMatch(csv,/AI 评分|undefined|null|NaN/)
})

test('CSV includes every filtered page and protects text cells',()=>{
  const rows=select({market:'bj',key:'symbol',dir:-1})
  const csv=stockCSV(rows,pack.date)
  assert.equal(csv.split('\r\n').length,rows.length+1)
  assert.ok(csv.split('\r\n').at(-1).includes(rows.at(-1).id.toUpperCase()))
  assert.equal(stockCSV([],pack.date),'')
  const target=stockCSV([{...rows[0],weight:.05,name:'=1,"2"'}],pack.date,true)
  assert.match(target,/"'=1,""2"""/)
  assert.match(target,/目标权重/)
  assert.match(target,/5\.00%/)
})

test('out-of-sample NAV retains the prior close, independently rebasing both lines',()=>{
  const b={full:{days:4},out_of_sample:{days:2},dates:['a','b','c','d','e'],strategy:[1,1.5,2,3,4],benchmark:[1,1,.5,1,.75]}
  const full=periodData(b,false), out=periodData(b,true)
  assert.deepEqual(full.values,b.strategy)
  assert.deepEqual(full.compare,b.benchmark)
  assert.deepEqual(out.dates,['c','d','e'])
  assert.deepEqual(out.values,[1,1.5,2])
  assert.deepEqual(out.compare,[1,2,1.5])
})

test('CSV preserves signed numeric percentages while escaping strings even in percentage columns',()=>{
  const stock={...base[0],name:'-3.50%',change:-.035,m20:-.01,m60:-.5,weight:.05}
  const csv=stockCSV([stock],pack.date,true)
  assert.match(csv,/,-3\.50%,-1\.00%,-50\.00%,/)
  assert.match(csv,/"'-3\.50%"/)
  assert.match(csv,/,5\.00%$/)
  assert.match(stockCSV([{...stock,m20:'-1+1'}],pack.date),/"'-1\+1"/)
})

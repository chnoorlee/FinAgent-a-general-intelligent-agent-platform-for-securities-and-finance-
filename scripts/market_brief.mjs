import {readFile,writeFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {loadMarket,universe} from '../site/market.js'
import {buildResearch} from '../site/research.js'
import {inputFacts,validFacts,validateBrief} from '../site/brief.js'

const model='deepseek-flash'
class BriefError extends Error {}
const requireThat=(condition,message)=>{ if(!condition) throw new BriefError(message) }
const asShanghai = time => new Date(time+8*3600000).toISOString().slice(0,10)

// Reject partial sessions, stale inputs and out-of-universe records before incurring API costs.
export function prepare(data,now=Date.now()) {
  const {date,completed_date,stocks}=data
  const today=Date.parse(asShanghai(now))
  const close=Date.parse(date+'T15:00:00+08:00')
  requireThat(data.mode==='ashare' && data.partial===false && date===completed_date && now>=close
    && /^20\d\d-\d\d-\d\d$/.test(date) && asShanghai(close)===date
    && today-Date.parse(date)<=3*86400000 && new Date(date).getUTCDay()%6!==0,
    'No recent completed A-share trading session')
  requireThat(stocks.length>=24 && stocks.length<=universe.length
    && new Set(stocks.map(s=>s.id)).size===stocks.length,'Insufficient or duplicate coverage')
  const facts={}
  for (const s of stocks) {
    requireThat(universe.some(u=>u.id===s.id) && s.partial===false && s.dates.at(-1)===date,
      'Stock date or identity mismatch')
    facts[s.id]=inputFacts(s)
    requireThat(validFacts(facts[s.id]),'Invalid metrics')
  }
  // Model sees ordinal identifiers and derived numbers only, never names, symbols or raw bars.
  const order=Object.keys(facts).sort()
  const rows=Object.fromEntries(order.map((id,i)=>['S'+i,facts[id]]))
  const counts=Object.values(rows)
  const breadth={
    sample:order.length,
    nearUp:counts.filter(a=>a[0]>0).length,nearDown:counts.filter(a=>a[0]<0).length,
    mediumUp:counts.filter(a=>a[1]>0).length,mediumDown:counts.filter(a=>a[1]<0).length,
    volumeAboveMean:counts.filter(a=>a[4]>100).length,
    drawdownBeyondTwentyPercent:counts.filter(a=>a[3]>2000).length
  }
  return {date,facts,order,input:{breadth,rows}}
}

const system = [
  '你是中文行情研究编辑。仅据输入数据写中文事实观察，不推断原因、资金流、未来表现或新闻，不给交易建议。',
  '仅返回JSON，结构示例 {"summary":"样本近月上涨居多，近季表现分化。","risk":"部分样本历史回撤较深，短期涨跌难以反映全部风险。","stocks":{"S0":"近月走强，近季表现仍偏弱，成交量低于近期均值。"}}。示例仅示格式，不照抄。',
  'summary概述样本涨跌分布，risk分析样本历史风险局限，各三十至六十个汉字，不将样本外推至全市场。',
  'breadth给出样本总数、近月及近季涨跌家数、成交高于均量家数和历史最大回撤超过百分之二十的家数。',
  'rows各列依次为近月涨跌、近季涨跌、近月日波动率、近年最大回撤幅度、当日成交量相对前二十日均量。',
  '前四列单位为基点，回撤按正值表示；末列等于一百为持平，大于一百为放量，小于一百为缩量。',
  'stocks必须覆盖每个S编号且每个编号单独一句，点出该样本近月与近季的方向关系以及最新成交量与前期均量的关系，不得比较不同样本，不要臆测连续走势。',
  '所有文本只含汉字和中文逗号句号，不得出现任何数字含中文数词、英文、代码、百分号或建议用语。编号仅作JSON键。只返回summary、risk和stocks，禁止复述breadth或rows。'
].join('\n')

export function assemble(prepared,output,now=Date.now()) {
  const {order,facts,date}=prepared
  requireThat(output && typeof output==='object' && Object.keys(output).every(k=>['risk','stocks','summary','breadth'].includes(k))
    && output.stocks && Object.keys(output.stocks).length===order.length,'Incomplete AI response')
  const stocks=Object.fromEntries(order.map((id,i)=>[id,output.stocks['S'+i]]))
  const brief={date,generatedAt:new Date(now).toISOString(),model,summary:output.summary,risk:output.risk,stocks,facts}
  requireThat(validateBrief(brief),'Rejected AI response content or missing IDs')
  return brief
}

export async function infer(prepared,key,request=fetch) {
  requireThat(key,'DeepSeek credentials missing')
  for (let attempt=0;attempt<2;attempt++) {
    const body={
      model,thinking:{type:'disabled'},response_format:{type:'json_object'},
      temperature:0.15,max_tokens:4096,
      messages:[{role:'system',content:system},{role:'user',content:JSON.stringify(prepared.input)}]
    }
    let response
    try {
      response=await request('https://api.deepseek.com/chat/completions',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(90000),
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify(body)
      })
    } catch {
      if (attempt===0) continue
      throw new BriefError('DeepSeek connection unavailable')
    }
    if (!response.ok) {
      if (attempt===0 && response.status>=500) continue
      throw new BriefError('DeepSeek http status '+response.status)
    }
    try {
      const choice=(await response.json()).choices?.[0]
      if (choice?.finish_reason==='stop') return assemble(prepared,JSON.parse(choice.message.content))
    } catch {
      // Do not log untrusted response text or use a rule-based substitute.
    }
  }
  throw new BriefError('DeepSeek response failed editorial or coverage checks')
}

export function shouldGenerate(prepared,previous) {
  if (previous===undefined) return true
  requireThat(validateBrief(previous),'Invalid prior brief')
  requireThat(previous.date<=prepared.date,'Refusing to replace a newer brief')
  return previous.date!==prepared.date
}

export async function generate(out,previous) {
  requireThat(out && out!==previous,'Provide a new output file and optionally a prior brief')
  const old=previous ? JSON.parse(await readFile(previous,'utf8')) : undefined
  const data=buildResearch(await loadMarket({queueMs:90000}))
  console.log('Verified '+data.stocks.length+' stocks and '+data.indices.length+' indices as of '+data.date)
  if (!shouldGenerate(data,old)) {
    console.log('Already generated for '+data.date)
    return
  }
  const prepared=prepare(data)
  const brief=await infer(prepared,process.env.DEEPSEEK_API_KEY)
  await writeFile(out,JSON.stringify(brief)+'\n',{flag:'wx'})
  console.log('Generated '+model+' brief for '+brief.date+' covering '+prepared.order.length+' stocks')
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  generate(...process.argv.slice(2)).catch(error=>{
    console.error(error instanceof BriefError ? error.message : 'Brief unavailable. Check the quote feed and input/output files.')
    process.exitCode=1
  })
}

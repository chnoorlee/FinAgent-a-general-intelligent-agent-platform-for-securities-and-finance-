// The model receives derived features only. Quote and study session dates
// must already match at the call site before a score is passed in.
const daily=['dayPct','openPct','intraPct','rangePct']
const history=['m20Pct','m60Pct','volPct','drawdownPct','volumeRatio','percentile']
const allowed=new Set(['traded',...daily,...history,'closePositionPct','vwapGapPct'])
const record=x=>x!==null && typeof x==='object' && Object.getPrototypeOf(x)===Object.prototype
const pct=x=>Number((x*100).toFixed(4))

function validFacts(f){
  if(!record(f)||!Object.entries(f).every(([k,v])=>allowed.has(k)&&Number.isFinite(v)))return false
  if(f.traded===0)return Object.keys(f).length===1
  if(f.traded!==1||!daily.every(k=>Object.hasOwn(f,k))||f.rangePct<0)return false
  if('closePositionPct' in f&&(f.closePositionPct<0||f.closePositionPct>100))return false
  return !history.some(k=>Object.hasOwn(f,k))||(history.every(k=>Object.hasOwn(f,k))
    &&f.volPct>=0&&f.drawdownPct>=0&&f.drawdownPct<=100&&f.volumeRatio>=0
    &&f.percentile>=0&&f.percentile<=100)
}

export function makeFacts(quote,score){
  if(!quote?.time)return null
  const {price,previous,open,high,low,change,amount,lots}=quote
  if(price==null)return {traded:0}
  const f={
    traded:1,dayPct:pct(change),openPct:pct(open/previous-1),intraPct:pct(price/open-1),
    rangePct:pct((high-low)/previous)
  }
  if(high>low)f.closePositionPct=pct((price-low)/(high-low))
  if(amount>0&&lots>0)f.vwapGapPct=pct(price*lots*100/amount-1)
  if(score?.score!=null){
    if(score.symbol!==quote.symbol||price!==score.price||!(Math.abs(change-score.change)<=1e-8))
      throw Error('Mismatched market observations')
    Object.assign(f,{
      m20Pct:pct(score.m20),m60Pct:pct(score.m60),volPct:pct(score.vol),drawdownPct:pct(score.dd),
      volumeRatio: Number(score.vr.toFixed(5)),percentile:Number(score.score.toFixed(2))
    })
  }
  if(!validFacts(f))throw Error('Invalid closing indicators')
  return f
}

function instructions(facts){
  const parts=[
    '你是中文证券研究编辑。只分析给出的匿名收盘指标，输出一个JSON对象，键为summary、volume、risk，值为三段不同的简明中文，各约三十至六十字。',
    '正文只用汉字和中文标点，定性表述，不写数字、百分比、代码或标题。禁止投资建议。不要推测买盘、卖盘、资金流向、盘中路径、外部事件、因果或后市。'
  ]
  if(!facts.traded)parts.push('当日无成交。分别说明价格、成交量及风险判断的局限。不得猜测原因，也不描述成交方向或变化。')
  else{
    parts.push('Pct表示百分数。dayPct是相对昨收涨跌，openPct是开盘相对昨收涨跌，intraPct是收盘相对开盘涨跌，rangePct是全天振幅。closePositionPct是收盘在当日高低区间的位置，零为最低，百为最高。vwapGapPct是收盘相对成交均价的偏离。缺失的指标不能推算。')
    if('volumeRatio' in facts)parts.push(
      'm20Pct、m60Pct依次为近月与近季涨跌，volPct为近月日波动率，drawdownPct为近季最大回撤幅度，volumeRatio为当日成交量除以前二十日均量，超过一为放量。percentile是横截面模型信号百分位，非胜率。',
      'summary对比当日涨跌与近月、近季表现，指出一致或背离。volume解读量比与当日收盘位置。risk结合波动和回撤说明哪些结论缺少支撑。'
    )
    else parts.push(
      '只有单日行情。summary比较开盘与昨收、收盘与开盘。volume只描述收盘在日内区间的位置和与成交均价的关系。risk结合振幅解释单日观察的局限，说明缺少跨期依据。不要使用放量、缩量、量比等词，也不能推断交易意愿。'
    )
  }
  return parts.join('\n')
}

const forbidden=/买|卖|持有|仓位|建仓|加仓|减仓|止盈|止损|抄底|追涨|做空|做多|看涨|看跌|目标价|建议|推荐|必然|保证收益|介入|入场|离场|预计|预测|有望|明日|将会|利好|利空|财报|政策|新闻|公告|主力|资金流|业绩|机构|大盘|板块|涨停|跌停|百分之|千分之|[零一二三四五六七八九十百千万亿两]+[倍元成点股手只]/
function narrative(text){
  return typeof text==='string'&&text.length>=6&&text.length<=180
    &&/^[\p{Script=Han}，。；、：“”！？（）]+$/u.test(text)&&/\p{Script=Han}{4}/u.test(text)
    &&!forbidden.test(text)
}
export function validNote(note){
  return record(note)&&Object.keys(note).sort().join() === 'risk,summary,volume'
    &&Object.values(note).every(narrative)&&new Set(Object.values(note)).size===3
}

// Reject direct contradictions in common directional phrasing. This is not
// intended to certify every possible natural-language interpretation.
function consistent(note,f){
  const text=Object.values(note).join('。')
  if(!f.traded)return /无成交|未成交|没有成交|无交易|未发生交易|未发生成交/.test(text)
    && !/收涨|收跌|放量|缩量|停牌/.test(text)
  if(!('volumeRatio' in f)&&/放量|缩量|量比(?:高于|低于)|成交量(?:高于|低于)/.test(text))return false
  if((f.volumeRatio<=1&&/放量|成交量(?:明显|显著|略)?高于/.test(text))
    ||(f.volumeRatio>=1&&/缩量|成交量(?:明显|显著|略)?低于/.test(text)))return false
  for(const [,term,move] of text.matchAll(/(当日|今日|近月|近季)(?:股价|价格|呈现|整体|累计|小幅|大幅|明显|略有|仍然)*(上涨|收涨|上行|走高|下跌|收跌|下行|走低)/g)){
    const change=term==='近月'?f.m20Pct:term==='近季'?f.m60Pct:f.dayPct
    if(/上涨|收涨|上行|走高/.test(move)?!(change>0):!(change<0))return false
  }
  return true
}

export async function interpret(facts,key,request=fetch){
  if(!validFacts(facts)||!key)throw Error('Interpretation unavailable')
  const body=JSON.stringify({
    model:'deepseek-flash',thinking:{type:'disabled'},response_format:{type:'json_object'},
    temperature:0.15,max_tokens:550,
    messages:[{role:'system',content:instructions(facts)},{role:'user',content:JSON.stringify(facts)}]
  })
  // No automatic retries. A timed-out request may already have been billed.
  try{
    const response=await request('https://api.deepseek.com/chat/completions',{
      method:'POST',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(18000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body
    })
    if(!response.ok){
      await response.body?.cancel()
      throw Error()
    }
    const choice=(await response.json()).choices?.[0]
    if(choice?.finish_reason==='stop'){
      const note=JSON.parse(choice.message.content)
      if(validNote(note)&&consistent(note,facts))return note
    }
  }catch{
    // Transport errors and untrusted response bodies must not reach the caller.
    throw Error('DeepSeek request failed')
  }
  throw Error('DeepSeek observation rejected')
}

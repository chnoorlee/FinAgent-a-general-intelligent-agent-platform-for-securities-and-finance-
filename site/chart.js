import { fmt, change, tone, esc } from './ui.js'

// Discontinuous series start a fresh subpath after every unavailable point.
const path = (values,x,y) => values.map((v,i)=>{
  if(!Number.isFinite(v))return ''
  return (Number.isFinite(values[i-1])?'L':'M')+x(i).toFixed(2)+' '+y(v).toFixed(2)
}).join('')

// Include the warm-up before the visible range, using the benchmark calendar.
// Missing sessions and suspensions cannot contribute to a trailing average.
export function chartHistory(stock,calendar,range) {
  const prices=new Map(stock.dates.map((date,i)=>[date,stock.volume[i]>0?stock.close[i]:null]))
  return calendar.slice(-range-20).map(date=>prices.get(date)??null)
}

// Trailing daily closes only. A gap invalidates its entire window.
export function movingAverage(history,period) {
  if(!Number.isSafeInteger(period) || period<1)throw new RangeError('Invalid moving average period')
  return Array.from(history,(_,i)=>{
    const start=i-period+1
    if(start<0)return null
    let sum=0
    for(let j=start;j<=i;j++) {
      if(!Number.isFinite(history[j]) || history[j]<=0)return null
      sum+=history[j]
    }
    return Number.isFinite(sum) ? sum/period : null
  })
}

export function sessionAverages(stock,calendar){
  const last=stock.dates.at(-1)
  // A stock alone cannot prove that intervening sessions were traded.
  const sessions=calendar.filter(d=>d<=last)
  const history=chartHistory(stock,sessions,sessions.length)
  const dates=new Map(sessions.map((d,i)=>[d,i]))
  return [5,20].map(period=>{
    const values=movingAverage(history,period)
    return {period,points:stock.dates.map(d=>values[dates.get(d)]??null)}
  })
}

function averages(history,values) {
  if(!Array.isArray(history) || history.length<values.length)return []
  const start=history.length-values.length
  if(!values.every((v,i)=>v===history[start+i]))return []
  return [5,20].map(period=>({
    period, points:movingAverage(history,period).slice(start)
  })).filter(s=>s.points.some(Number.isFinite))
}

let counter=0
function gradient(color) {
  const id='fill'+(++counter)
  const defs=`<defs><linearGradient id="${id}" x2="0" y2="1">
    <stop stop-color="${color}" stop-opacity=".31"/>
    <stop offset=".58" stop-color="${color}" stop-opacity=".11"/>
    <stop offset="1" stop-color="${color}" stop-opacity=".008"/>
  </linearGradient></defs>`
  return {id,defs}
}

export function spark(values,count=32) {
  const points=values.slice(-count)
  if(points.length<2)return ''
  const min=Math.min(...points), spread=Math.max(...points)-min
  const y=n=>spread ? 35-30*(n-min)/spread : 20
  const line=path(points,i=>2.5+102.5*i/(points.length-1),y)
  const {id,defs}=gradient('currentColor')
  return `<svg viewBox="0 0 110 42" aria-hidden="true" preserveAspectRatio="none" class="spark ${tone(change(values))}">
    ${defs}<path d="${line}V42H2.5Z" fill="url(#${id})"/>
    <g fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round">
      <path d="${line}" stroke-width="1.7" vector-effect="non-scaling-stroke"/>
      <path d="M105 ${y(points.at(-1))}h.01" stroke-width="4.2" vector-effect="non-scaling-stroke"/>
    </g>
  </svg>`
}

// Use uniform, rounded price increments. The last-value tag owns its row on the axis.
function scale(min,max,digits,top,bottom) {
  const unit=10**-digits
  const target=Math.max(unit,(max-min || unit*4)/(bottom-top<155 ? 4 : 5))
  const base=10**Math.floor(Math.log10(target))
  const factor=[1,1.5,2,2.5,3,4,5,6,8,10].find(n=>n*base>=target) || 10
  const step=Math.ceil(factor*base/unit-1e-8)*unit
  const mid=(min+max)/2, span=Math.max(max-min,4*unit)
  const lo=mid-span/2, hi=mid+span/2
  const y=n=>top+(bottom-top)*(hi-n)/span
  const ticks=[]
  const start=Math.ceil(lo/step)
  for(let i=0; i<6 && (start+i)*step<=hi; i++) ticks.push((start+i)*step)
  return {y,ticks}
}

function candleSeries({values,opens,highs,lows},x,y,bar,color) {
  return values.map((close,i)=>{
    const top=y(Math.max(close,opens[i]))
    const h=Math.max(.9,Math.abs(y(close)-y(opens[i])))
    return `<g fill="${color(i)}">
      <path d="M${x(i)} ${y(highs[i])}V${y(lows[i])}" stroke="${color(i)}" stroke-width="${Math.min(1.1,bar)}"/>
      <rect x="${x(i)-bar/2}" y="${top}" width="${bar}" height="${h}"/>
    </g>`
  }).join('')
}

// Prices and strategy wealth share the same session axis. Never infer missing OHLC bars.
export function chart(host,options) {
  const {dates,values,volumes,compare,label,second,digits=2,opens,highs,lows}=options
  const width=host.clientWidth, height=host.clientHeight
  const end=values.length-1
  if(!width || !height || end<1)return
  const candles=[opens,highs,lows].every(a=>Array.isArray(a) && a.length===values.length)
  const overlays=options.sessionMA?
    options.sessionMA.map(({period,points})=>({period,points:points.slice(-values.length)})).filter(s=>s.points.some(Number.isFinite)):
    averages(options.history,values)
  const extra=overlays.flatMap(s=>s.points.filter(Number.isFinite))
  const max=Math.max(...(candles?highs:values),...(compare||[]),...extra)
  const min=Math.min(...(candles?lows:values),...(compare||[]),...extra)
  const bottom=height-26
  const volumeHeight=volumes ? Math.max(36,Math.min(66,height*.19)) : 0
  const floor=volumes ? bottom-volumeHeight-10 : bottom
  const {y,ticks}=scale(min,max,digits,15,floor-11)
  const lastY=y(values[end]), latest=fmt(values[end],digits)
  const axis=width-Math.max(54,fmt(max,digits).length*7.4+15)
  const left=8, right=axis-9
  const step=(right-left)/end
  const x=i=>left+step*i
  const bar=Math.min(14,step*.73)
  const color=i=>{
    const base=candles?opens[i]:values[i-1]
    return `var(--${tone(values[i]-base)||'muted'})`
  }

  const grid=ticks.map(val=>{
    const h=y(val)
    const text=Math.abs(h-lastY)>21 ? `<text x="${width-5}" y="${h+4}" text-anchor="end">${fmt(val,digits)}</text>` : ''
    return `<path d="M0 ${h}H${axis}" stroke="var(--line)" opacity=".72"/>${text}`
  }).join('')
  const count=Math.min(8,end+1,Math.max(right-left<130?2:3,Math.floor((right-left)/78)+1))
  const dateAxis=Array.from({length:count},(_,i)=>{
    const ix=Math.round(i*end/(count-1)), edge=i===0 || i===count-1
    const vertical=edge?'':`<path d="M${x(ix)} 4V${bottom}" stroke="var(--line)" opacity=".44"/>`
    return `${vertical}<text x="${x(ix)}" y="${height-5}" text-anchor="${i===0?'start':edge?'end':'middle'}">${esc(dates[ix].slice(5).replace('-','/'))}</text>`
  }).join('')
  let bars=''
  if(volumes) {
    const peak=Math.max(...volumes)||1
    bars=`<path d="M0 ${floor+2}H${axis}" stroke="var(--line)"/>
      <text x="${width-5}" y="${bottom-volumeHeight/2+3}" text-anchor="end">成交量</text>
      <g opacity=".8">${volumes.map((v,i)=>{
        const h=v*volumeHeight/peak
        return `<rect x="${x(i)-bar/2}" y="${bottom-h}" width="${bar}" height="${h}" rx="${Math.min(bar/4,.9)}" fill="${color(i)}"/>`
      }).join('')}</g>`
  }

  const movingLines=overlays.map(({period,points})=>
    `<path data-ma="${period}" d="${path(points,x,y)}" fill="none" stroke="var(--ma${period})"
       stroke-width="${width<400?1.3:1.6}" stroke-linecap="round" stroke-linejoin="round"/>`
  ).join('')
  const line=path(values,x,y)
  const {id,defs}=gradient('var(--plot)')
  const series=candles ? candleSeries(options,x,y,bar,color)+movingLines : `
    ${defs}<path d="${line}V${floor}H${left}Z" fill="url(#${id})"/>${movingLines}
    <path d="${line}" fill="none" stroke="var(--plot)" stroke-width="2.25" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${right}" cy="${lastY}" r="8" fill="var(--plot)" opacity=".2"/>
    <circle cx="${right}" cy="${lastY}" r="4" fill="var(--plot)" stroke="var(--panel)" stroke-width="1.6"/>`
  host.innerHTML=`<svg width="${width}" height="${height}" aria-hidden="true">
    ${grid}${dateAxis}${bars}
    <path d="M0 ${lastY}H${axis}" stroke="var(--plot)" stroke-dasharray="4 4" opacity=".58"/>
    ${series}
    ${compare?`<path d="${path(compare,x,y)}" fill="none" stroke="var(--orange)" stroke-width="1.8" stroke-linejoin="round"/>`:''}
    <rect x="${axis}" y="${lastY-10}" width="${width-axis}" height="20" rx="5" fill="var(--plot)"/>
    <text x="${(width+axis)/2}" y="${lastY+4}" font-weight="650" text-anchor="middle" fill="var(--panel)">${latest}</text>
    <g class="cursor" visibility="hidden">
      <path stroke="var(--muted)" stroke-dasharray="3 4" fill="none"/>
      <circle r="4.5" stroke="var(--panel)" fill="var(--plot)" stroke-width="2"/>
    </g>
    </svg><div class="tooltip" hidden></div>`

  const cursor=host.querySelector('.cursor'), tip=host.querySelector('.tooltip')
  let current=end
  host.tabIndex=0
  host.setAttribute('role','slider')
  host.setAttribute('aria-label',label+(candles?'日 K 线':'走势')+'，用方向键逐日浏览')
  host.setAttribute('aria-valuemin','0')
  host.setAttribute('aria-valuemax',String(end))
  function select(i,visible=true) {
    current=Math.max(0,Math.min(end,i))
    const rows=[dates[current]]
    if(candles)rows.push('开盘  '+fmt(opens[current]),'最高  '+fmt(highs[current]),'最低  '+fmt(lows[current]))
    rows.push(label+'  '+fmt(values[current],digits))
    for(const {period,points} of overlays) {
      if(Number.isFinite(points[current]))rows.push('MA'+period+'  '+fmt(points[current]))
    }
    if(compare) rows.push(second+'  '+fmt(compare[current],digits))
    if(volumes) rows.push('成交量  '+fmt(volumes[current]/10000)+' 万股')
    host.setAttribute('aria-valuenow',String(current))
    host.setAttribute('aria-valuetext',rows.join('，'))
    cursor.setAttribute('visibility',visible?'visible':'hidden')
    tip.hidden=!visible
    if(!visible)return
    const cx=x(current), cy=y(values[current])
    cursor.querySelector('path').setAttribute('d',`M${cx} 4V${bottom}M0 ${cy}H${axis}`)
    cursor.querySelector('circle').setAttribute('cx',cx)
    cursor.querySelector('circle').setAttribute('cy',cy)
    tip.textContent=rows.join('\n')
    const w=tip.offsetWidth
    tip.style.left=Math.max(0,cx+(cx+w+14>width?-w-12:12))+'px'
  }
  select(end,host.ownerDocument?.activeElement===host)
  host.onpointermove=e=>select(Math.round((e.clientX-host.getBoundingClientRect().left-left)/step))
  host.onpointerdown=host.onpointermove
  host.onpointerleave=e=>{if(e.pointerType!=='touch')select(current,false)}
  host.onblur=()=>select(current,false)
  host.onfocus=()=>select(current)
  host.onkeydown=e=>{
    const index={ArrowLeft:current-1,ArrowRight:current+1,ArrowUp:current+1,ArrowDown:current-1,Home:0,End:end}[e.key]
    if(index!==undefined){e.preventDefault();select(index)}
    if(e.key==='Escape') select(current,false)
  }
}

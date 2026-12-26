import { fmt, change, tone } from './ui.js'

const path = (values, x, y) => values.map((v,i) => (i?'L':'M')+x(i).toFixed(1)+' '+y(v).toFixed(1)).join('')
let counter = 0
function gradient(color) {
  const id = 'fill'+(++counter)
  return {id, defs:`<defs><linearGradient id="${id}" x2="0" y2="1"><stop stop-color="${color}" stop-opacity=".22"/><stop offset="1" stop-color="${color}" stop-opacity=".006"/></linearGradient></defs>`}
}
export function spark(values,count=32) {
  const points = values.slice(-count)
  const min = Math.min(...points)
  const spread = Math.max(...points)-min || 1
  const line = path(points,i=>i*110/(points.length-1),v=>36-(v-min)*32/spread)
  const {id,defs} = gradient('currentColor')
  return `<svg viewBox="0 0 110 42" aria-hidden="true" preserveAspectRatio="none" class="spark ${tone(change(values))}">${defs}<path d="${line}V42H0Z" fill="url(#${id})"/><path d="${line}" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`
}

// Render the same date-aligned visual for quotes, industry indices and strategy wealth.
export function chart(host, {dates, values, volumes, compare, label, second, digits=2}) {
  const width = host.clientWidth, height = host.clientHeight
  if (!width || !height) return
  const end = values.length-1
  const left = digits===3?44:Math.max(41,fmt(Math.max(...values),digits).length*7+8)
  const right = width-9, bottom=height-26
  const floor = volumes ? bottom-58 : bottom
  const max = Math.max(...values,...(compare||[])), min = Math.min(...values,...(compare||[]))
  const gap = (max-min || 1)/4
  const x = i => left + i*(right-left)/end
  const y = n => floor-10-(floor-29)*(n-min)/(4*gap)
  const line = path(values,x,y)
  const {id,defs} = gradient('var(--plot)')
  const grid = Array.from({length:5},(_,i)=>{
    const val=min+gap*i, h=y(val)
    return `<text x="0" y="${h+4}">${fmt(val,digits)}</text><path d="M${left} ${h}H${right}" stroke="var(--line)" stroke-dasharray="4 4"/>`
  })
  const ticks = Math.min(7,Math.max(3,Math.floor((right-left)/85)))
  const datesAxis = Array.from({length:ticks},(_,i)=>{
    const ix=Math.round(i*end/(ticks-1))
    return `<text x="${x(ix)}" y="${height-4}" text-anchor="${i===0?'start':i===ticks-1?'end':'middle'}">${dates[ix].slice(5).replace('-','/')}</text>`
  })
  let bars=''
  if (volumes) {
    const peak = Math.max(...volumes)
    const w = Math.max(.8, Math.min(14, (x(1)-left)*.68))
    bars = `<text x="0" y="${bottom-27}">成交量</text><g opacity=".55">${volumes.map((v,i)=>{
      const h = v*44/(peak||1)
      return `<rect x="${x(i)-w/2}" y="${bottom-h}" width="${w}" height="${h}" fill="var(--${!i?'muted':values[i]>=values[i-1]?'rise':'fall'})"/>`
    }).join('')}</g>`
  }
  host.innerHTML = `<svg width="${width}" height="${height}" aria-hidden="true">${defs}
    ${grid.join('')}${datesAxis.join('')}${bars}
    <path d="${line}V${floor}H${left}Z" fill="url(#${id})"/>
    ${compare?`<path d="${path(compare,x,y)}" fill="none" stroke="var(--orange)" stroke-width="2" stroke-linejoin="round"/>`:''}
    <path d="${line}" fill="none" stroke="var(--plot)" stroke-width="2.35" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${right}" cy="${y(values[end])}" r="8" fill="var(--plot)" opacity=".16"/>
    <circle cx="${right}" cy="${y(values[end])}" r="4" fill="var(--plot)" stroke="var(--panel)" stroke-width="1.5"/>
    <g class="cursor" visibility="hidden"><path d="M0 4V${bottom}" stroke="var(--muted)" stroke-dasharray="4 3"/><circle r="4.5" stroke="var(--panel)" fill="var(--plot)" stroke-width="2"/></g>
    </svg><div class="tooltip" hidden></div>`
  const cursor=host.querySelector('.cursor'), tip=host.querySelector('.tooltip')
  let current=end
  host.tabIndex=0
  host.setAttribute('role','slider')
  host.setAttribute('aria-label',label+'走势，用方向键逐日浏览')
  host.setAttribute('aria-valuemin','0')
  host.setAttribute('aria-valuemax',String(end))
  function select(i,visible=true) {
    current=Math.max(0,Math.min(end,i))
    const rows=[dates[current],label+'  '+fmt(values[current],digits)]
    if(compare) rows.push(second+'  '+fmt(compare[current],digits))
    if(volumes) rows.push('成交量  '+fmt(volumes[current]/10000)+' 万股')
    host.setAttribute('aria-valuenow', String(current))
    host.setAttribute('aria-valuetext', rows.join('，'))
    cursor.setAttribute('visibility',visible?'visible':'hidden')
    tip.hidden=!visible
    if(!visible) return
    cursor.setAttribute('transform',`translate(${x(current)} 0)`)
    cursor.querySelector('circle').setAttribute('cy',y(values[current]))
    tip.textContent=rows.join('\n')
    tip.style.left=Math.max(0, x(current) + (x(current)+tip.offsetWidth+14>width?-tip.offsetWidth-12:12))+'px'
  }
  select(end,false)
  host.onpointermove=e=>select(Math.round((e.clientX-host.getBoundingClientRect().left-left)*end/(right-left)))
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

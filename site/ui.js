// Line icons share a 24-unit grid.
const paths = {
  heatmap:'M3 3h8v10H3zM3 17h8v4H3zM15 3h6v5h-6zM15 12h6v9h-6z',
  map:'M3 5h9m-9 6h5m-5 6h9m4-15c-.5 5-1.5 7-6 8 4.5 1 5.5 3 6 8 .5-5 1.5-7 6-8-4.5-1-5.5-3-6-8Z',
  wave:'M2 13h4l3-9 5 16 3-10 2 3h3',
  closeup:'M3 17l6-6 4 4 8-9M15 6h6v6',
  closedown:'M3 7l6 6 4-4 8 9M15 18h6v-6',
  trend:'M2 18l6-9 5 4 8-10M2 22h20',
  clock:'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0M12 6v6l4 2',
  scan:'M4 8V4h4m8 0h4v4M4 16v4h4m8 0h4v-4M7 12h10m-5-5v10',
  refresh:'M20 11a8 8 0 1 0-2 6M20 4v7h-7',
  desk: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  screen: 'M3 4h18l-7 8v7l-4 2v-9z',
  star: 'm12 2 3 6.5 7 1-5 5 1.2 7L12 18l-6.2 3.5 1.2-7-5-5 7-1z',
  risk: 'M11 3a9 9 0 1 0 10 10H11zM15 2v7h7a9 9 0 0 0-7-7Z',
  test: 'M3 3v18h18M6 15l5-5 3 3 7-8M16 5h5v5',
  report: 'M6 2h8l5 5v15H5V2zM14 2v6h5M9 12h6M9 16h5',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v6M12 7v.1',
  out:'M5 19 19 5M6 5h13v13',
  shield: 'M12 2 4 5v7q0 6 8 10 8-4 8-10V5zM8.5 12l2.5 2.5 5-5',
  github:'M9 21c-4 .9-4-2-6-3m12 4v-3.5c0-1-.2-1.7-.8-2.2 2.7-.3 5.8-1.4 5.8-6a5 5 0 0 0-1.4-3.6c.3-1.1.3-2.4-.2-3.7 0 0-1.2-.4-3.8 1.3a13 13 0 0 0-6 0C6 2.6 4.8 3 4.8 3a5.2 5.2 0 0 0-.1 3.7 5 5 0 0 0-1.4 3.6c0 4.6 3 5.7 5.8 6-.6.5-.8 1.2-.8 2.2V22',
  menu:'M3 6h18M3 12h18M3 18h18', calendar:'M3 5h18v16H3zM7 3v4M17 3v4M3 10h18',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5 5',
  moon:'M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10Z',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M2 12h1m18 0h1M12 2v1m0 18v1M4.9 4.9l1 1m12.2 12.2 1 1M4.9 19.1l1-1M18.1 5.9l1-1',
  download:'M12 3v12M7 10l5 5 5-5M4 15v5h16v-5',
  chevron:'m9 6 6 6-6 6', down:'m6 9 6 6 6-6', arrow:'M4 12h16m-6-6 6 6-6 6',
  expand:'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  ai:'M10 3c1 7 2 8 9 9-7 1-8 2-9 9-1-7-2-8-9-9 7-1 8-2 9-9Zm9-2v6m-3-3h6m-2 12v4m-2-2h4',
  technical:'M3 16l6-6 4 4 8-9m-6 0h6v6M3 21h18',
  fundamental:'M5 20v-7m7 7V4m7 16V9',
  sentiment:'M3 4h18v13H9l-6 4zM7 9h10M7 13h6',
  close:'M6 6l12 12M6 18 18 6', sort:'m8 8 4-4 4 4M8 16l4 4 4-4',
  layers:'m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  check:'m5 12 4 4L19 6', market:'M5 5v14M3 8h4v7H3zM12 2v14M10 5h4v8h-4zM19 9v13M17 12h4v7h-4z'
}
export const icon = (name, size=18) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="${paths[name]}"/></svg>`
export const fmt = (n, digits=2) => n.toLocaleString('en-US',{minimumFractionDigits:digits, maximumFractionDigits:digits})
export const signed = (n, digits) => (n>0?'+':'')+fmt(n,digits)
export const pct = (n, sign=false) => (sign?signed:fmt)(n*100)+'%'
export const tone = n => n>0?'rise':n<0?'fall':''
export const change = values => values.at(-1)/values.at(-2)-1
export const esc = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')

// Decorative contour lines stay outside the data plots.
export function ribbon() {
  const lines=Array.from({length:48},(_,i)=>{
    const f=i/47
    return `<path d="M-10 ${102-f*51} C85 ${132-f*131} 120 ${-36+f*236} 246 ${54-f*43}"/>`
  })
  return `<svg viewBox="0 0 232 148" fill="none" stroke="currentColor" stroke-width=".75" aria-hidden="true">${lines.join('')}</svg>`
}

// Decorative riverfront. Geometry is fixed and separate from market data.
export function skyline() {
  const series=(length,draw)=>Array.from({length},(_,i)=>draw(i)).join('')
  const towers=(widths,heights,offset,level,style)=>series(heights.length,i=>{
    const w=widths[i%widths.length], h=heights[i]
    const x=offset+i*level
    return `<g transform="translate(${x} ${128-h})">
      <path fill="url(#fa-wall)" d="M0 ${h}V3L${w*.68} 0L${w} 3V${h}"/>
      <rect y="4" width="${w*.68}" height="${h-4}" fill="url(#fa-${style})"/>
      <path fill="none" stroke="currentColor" stroke-width=".7" d="M0 ${h}V3L${w*.68} 0V${h}M${w*.68} 0l${w*.32} 3"/>
      ${i%4===1?`<path stroke="currentColor" stroke-width=".7" d="M3 2v-6M6 1v-3"/>`:''}
    </g>`
  })
  const pearl=r=>`<circle r="${r}" fill="url(#fa-globe)"/><ellipse rx="${r}" ry="${r*.24}"/><ellipse rx="${r*.6}" ry="${r}"/>`
  return `<svg viewBox="0 0 960 164" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="fa-wall" x2="1" y2=".35">
        <stop stop-color="var(--shore)"/><stop offset="1" stop-color="var(--tower)"/>
      </linearGradient>
      <radialGradient id="fa-globe" cx=".3" cy=".3" r=".74">
        <stop stop-color="currentColor"/><stop offset="1" stop-color="var(--tower)"/>
      </radialGradient>
      <pattern id="fa-lit" width="12" height="9" patternUnits="userSpaceOnUse">
        <path stroke="currentColor" stroke-width="1" d="M0 1h2m2 0h1m4 0h2M3 4h4M0 7h4m2 0h1m1 0h3" opacity=".65"/>
      </pattern>
      <pattern id="fa-stripes" width="5" height="3" patternUnits="userSpaceOnUse">
        <path d="M0 1h4" stroke="currentColor" opacity=".56"/>
      </pattern>
      <pattern id="fa-grid" width="46" height="32" patternUnits="userSpaceOnUse">
        <path d="M46 0H0V32" stroke="currentColor" opacity=".16" stroke-width=".8"/>
        <path d="M0 1h2" stroke="currentColor" opacity=".55"/>
      </pattern>
      <path id="fa-star" d="M-5 0l4-1 1-5 1 5 5 1-5 1-1 5-1-5Z" fill="currentColor"/>
      <g id="fa-bank">
        <g opacity=".35">${towers([15,27,12,18,21],[16,32,24,17,39,33,18,27,43,38,21,48,52,37,60,46,31,42,54,63,52,75,35,40,27,53,42,64,31,35,58,42,34,46,22,31,51,34,18,17,35,28,22,18,10],76,18,'lit')}</g>
        <g opacity=".8">${towers([22,16,26,17],[33,29,36,23,58,65,38,34,45,29,35,49,62,70,42,41,57,34,26,36,54,44,43,35,48,71,42,23,33,45,27,36],185,19,'stripes')}</g>
        <g stroke="currentColor" stroke-width=".95">
          <g transform="translate(386)">
            <path d="M-20 127-4 95V52H4V95L20 127M-12 127 0 97 12 127M0 126V17M-1.5 52V35h3V52M-6 75H6M-6 78H6M-6 81H6"/>
            <g transform="translate(0 95)">${pearl(13)}</g>
            <g transform="translate(0 54)">${pearl(8.5)}</g>
            <circle cy="35" r="2.7" fill="currentColor"/><use href="#fa-star" y="17"/>
          </g>
          <g transform="translate(488)">
            <path fill="url(#fa-wall)" fill-rule="evenodd" d="M-14 127-8 35 10 39 16 127ZM-5 41H7L5 51H-3Z"/>
            <path d="M-13 126-6 52H8L9 126" fill="url(#fa-stripes)"/>
            <path d="M-8 35 11 126M9 39-14 126" opacity=".68"/>
          </g>
          <g transform="translate(527)">
            <path d="M0 126V44M-1 60V51H1V60"/>
            ${series(11,i=>{
              const w=3+i*1.09
              return `<path transform="translate(0 ${57+i*6})" d="M-${w} 7V3L0 0L${w} 3V7Z" fill="url(#fa-wall)"/>`
            })}
          </g>
          <g transform="translate(565)">
            <path d="M-17 127Q-3 63-7 12Q5 7 12 13Q8 43 19 127" fill="url(#fa-wall)"/>
            <path d="M-16 127Q-5 65-6 17L11 14Q5 74-16 127" fill="url(#fa-stripes)"/>
            <path d="M-7 12Q6 48 13 126M-6 17L12 13M-1 127Q16 80 11 38" opacity=".64"/>
          </g>
          <path d="M620 128V68l18-13v73M630 128V65L638 55M273 128V78H298V128M279 78v-8h13v8" fill="url(#fa-lit)"/>
        </g>
        ${towers([24,17,29,21,14],[12,22,14,22,9,18,14,25,24,16,35,26,17,26,15,11,15,10,17,29,23,16,26,18,10,15,21,25,31,29,21,14,19,24,17,28,14,19],81,21,'lit')}
        <path d="M0 128H960M100 126h760" stroke="currentColor" opacity=".8"/>
      </g>
    </defs>
    <rect width="960" height="128" fill="url(#fa-grid)"/>
    <g stroke="currentColor" stroke-width=".7" opacity=".38">
      <path d="M10 128Q302 -26 607 103M289 122Q541 -35 819 111M71 56Q450 187 859 25" stroke-dasharray="3 4"/>
      <path d="M0 60Q207 171 444 75T950 72M218 114Q430 -11 690 83" opacity=".63"/>
    </g>
    <use href="#fa-star" x="289" y="62"/><use href="#fa-star" x="702" y="57"/>
    <use href="#fa-bank"/>
    <use href="#fa-bank" transform="translate(0 164) scale(1 -.28)" opacity=".32"/>
    <g stroke="currentColor">
      ${series(62,i=>`<path opacity="${(i%5+1)/10}" d="M${(i*113)%879} ${131+(i*13)%30}h${10+(i*31)%80}"/>`)}
    </g>
  </svg>`
}

// Line icons share a 24-unit grid.
const paths = {
  panel:'M3 4h18v16H3zM9 4v16m7-11-3 3 3 3',
  map:'M3 3h8v10H3zM3 17h8v4H3zM15 3h6v5h-6zM15 12h6v9h-6z',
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

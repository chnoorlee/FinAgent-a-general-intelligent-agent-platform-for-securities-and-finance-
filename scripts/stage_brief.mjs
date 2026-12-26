import {readFile, writeFile} from 'node:fs/promises'
import {validateBrief} from '../site/brief.js'
import {universe} from '../site/market.js'

const [, , input, destination]=process.argv
const latest=JSON.parse(await readFile(input,'utf8'))
const current=JSON.parse(await readFile(destination,'utf8'))
if(!validateBrief(latest) || !Object.keys(latest.facts).every(id=>universe.some(s=>s.id===id))
    || Date.parse(latest.generatedAt)>Date.now()+300000) {
  throw new Error('Invalid closing report')
}
if(latest.date>=current.date) {
  await writeFile(destination,JSON.stringify(latest)+'\n')
  console.log('Staged verified report for '+latest.date)
}

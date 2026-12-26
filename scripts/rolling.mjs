// Only replace the older slot. A failed upload leaves the last verified session intact.
import {execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {rotation} from './publications.mjs'
import {decodeStudy} from '../site/study.js'
import {validSnapshot,comparePacks} from '../site/quotes.js'

const release='finagent-rolling'
const [command,type,dir]=process.argv.slice(2)
if(!['quotes','study'].includes(type)||dir!==process.env.RUNNER_TEMP||!dir)throw Error('Invalid rolling store')
const gh=(...args)=>execFileSync('gh',args,{encoding:'utf8',maxBuffer:3000000})
const assets=JSON.parse(gh('release','view',release,'--json','assets')).assets
function validate(data){
  if(type==='study')decodeStudy(data)
  else if(!validSnapshot(data)||data.rows.some(r=>r.length===12&&r[3]<'15:00:00'))throw Error('Invalid closing quotes')
}
const candidates=[]
let rejected=0
for(const slot of ['a','b']){
  const name=type+'-'+slot+'.json'
  const asset=assets.find(s=>s.name===name)
  if(!asset)continue
  // Never replace a slot whose age is unknown due to a transport failure.
  try {
    if(asset.size>2500000)throw Error('Unexpected release size')
    const data=JSON.parse(gh('release','download',release,'-p',name,'-O','-'))
    validate(data)
    candidates.push({name,data})
  }catch(error){
    if(command==='publish' && ('status' in error || error.code))throw error
    console.warn('Ignoring unreadable publication',name)
    rejected++
  }
}
if(rejected && !candidates.length)throw Error('No verified slot available')
const {last,next}=rotation(type,candidates)
if(command==='read'){
  let chosen=last?.data
  if(type==='quotes'){
    const bundled=JSON.parse(readFileSync('site/quotes.json','utf8'))
    validate(bundled)
    if(comparePacks(bundled,chosen)>0)chosen=bundled
  }
  if(chosen)writeFileSync(join(dir,type+'.json'),JSON.stringify(chosen)+'\n')
  if(type==='study')writeFileSync(join(dir,'through'),last?.data.date||'')
}else if(command==='publish'){
  const file=join(dir,'new.json')
  if(!existsSync(file))process.exit(0)
  const raw=readFileSync(file,'utf8')
  if(Buffer.byteLength(raw)>2500000)throw Error('Oversized publication')
  const data=JSON.parse(raw)
  validate(data)
  if(last&&data.date===last.data.date){
    console.log('Already published',type,data.date)
    process.exit(0)
  }
  if(last&&data.date<last.data.date)throw Error('Not a newer publication')
  const name=next
  const path=join(dir,name)
  writeFileSync(path,raw,{flag:'wx'})
  gh('release','upload',release,path,'--clobber')
  if(gh('release','download',release,'-p',name,'-O','-')!==raw)throw Error('Publication check failed')
  console.log('Published and verified',name,data.date,Buffer.byteLength(raw),'bytes')
}else throw Error('Unknown operation')

import {readFile,writeFile} from 'node:fs/promises'
import {quoteBoard,validSnapshot} from '../site/quotes.js'
import {collect} from './quote_feed.mjs'

const [previousFile,output]=process.argv.slice(2)
const previous=JSON.parse(await readFile(previousFile,'utf8'))
if(!validSnapshot(previous))throw Error('Invalid previous snapshot')
const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10)
if(previous.date===today&&quoteBoard(previous).from>='15:00:00'){
  console.log('Already verified the closing session',today)
  process.exit(0)
}
const next=await collect(previous,{timeout:150000,cloud:true})
const b=quoteBoard(next)
console.log(b.date,b.from,b.to,b.quoted,'traded',b.total,'directory records',b.providers,b.directory)
if(b.from<'15:00:00')throw Error('Not a closing observation')
if(next.directory==='previous')console.warn('CNINFO unavailable, using verified directory from',b.directoryDate)
if(next.date>previous.date)await writeFile(output,JSON.stringify(next)+'\n',{flag:'wx'})
else console.log('No newer verified session')

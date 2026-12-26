import {adjustSina} from '../site/market.js'
import assert from 'node:assert/strict'
import test from 'node:test'

test('ex-date adjustment uses the divisor effective that session, leaving volume unchanged',()=>{
  const daily=['2024-06-03','2024-06-04','2024-06-05'].map((day,i)=>({
    day,open:'10',high:'11',low:'4',close:i?'5':'10',volume:'6000'
  }))
  const text='var sh601288qfq={"total":2,"data":[{"d":"2024-06-04","f":"1"},{"d":"1900-01-01","f":"2"}]}\n/* signature */'
  const bars=adjustSina('sh601288',daily,text)
  assert.deepEqual(bars.map(r=>Number(r[2])),[5,5,5])
  assert.deepEqual(bars.map(r=>r[5]),Array(3).fill('6000'))
  for(const bad of ['wrong',text.replace('601288','600001'),text.replace('1900','2025'),
    text.replace('"2"','"0"'),text.replace('06-04','06-06'),text.replace('06-04','02-30'),text+';foo()']){
    assert.throws(()=>adjustSina('sh601288',daily,bad))
  }
})

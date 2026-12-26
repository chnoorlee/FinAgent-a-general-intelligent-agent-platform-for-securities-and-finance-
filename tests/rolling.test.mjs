import test from 'node:test'
import assert from 'node:assert/strict'
import {rotation} from '../scripts/publications.mjs'

for(const type of ['study','quotes']){
  test(type+' overwrites only the older slot, even if storage lists assets out of order',()=>{
    const files=new Map()
    const read=()=>rotation(type,[...files.values()].reverse())
    assert.equal(read().last,undefined)
    for(const day of [21,22,23,24,25]){
      const {last,next}=read()
      const date='2026-12-'+day
      if(day>21)assert.equal(last.data.date,'2026-12-'+(day-1))
      assert.notEqual(next,last?.name)
      files.set(next,{name:next,data:{date}})
      assert.ok(files.size<=2)
      assert.equal(read().last.data.date,date)
    }
    const survivor=read().last
    assert.equal(survivor.name,type+'-a.json')
    assert.equal(read().next,type+'-b.json')
    files.delete(survivor.name)
    assert.equal(read().last.data.date,'2026-12-24')
    assert.equal(read().next,survivor.name)
  })
}

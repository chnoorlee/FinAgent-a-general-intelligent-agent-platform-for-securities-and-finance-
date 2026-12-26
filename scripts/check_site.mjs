import {readdir} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {validateBrief} from '../site/brief.js'
import {validSnapshot} from '../site/quotes.js'
import quotes from '../site/quotes.json' with {type:'json'}
import brief from '../site/brief.json' with {type:'json'}

// Refuse unexpected files or symlinks in either public directory.
async function verifyDirectory(name, allowed) {
  const files=await readdir(new URL('../'+name+'/',import.meta.url),{withFileTypes:true})
  assert.deepEqual(files.map(f=>f.name).sort(),allowed.sort(),'Check public files in '+name)
  assert.ok(files.every(f=>f.isFile()),'Expected regular files in '+name)
}
await verifyDirectory('site',['index.html','style.css','brand.svg','app.js','ui.js','views.js',
  'chart.js','market.js','quotes.js','quotes.json','board.js','study.js','lab.js','lab.css','desk.js','research.js',
  'insight.js','insight.css','evidence.js','brief.js','brief.json'])
await verifyDirectory('api',['brief.mjs','bars.mjs','market.mjs','study.mjs','insight.mjs'])
assert.ok(validSnapshot(quotes),'Invalid market snapshot')
assert.ok(validateBrief(brief),'Missing or invalid closing report')
console.log('Verified static files and closing report for',brief.date)

import test from 'node:test'
import assert from 'node:assert/strict'
import bundled from '../site/brief.json' with {type:'json'}
import handler from '../api/brief.mjs'

// Shift report metadata by whole weeks for deterministic, offline freshness tests.
const week=7*86_400_000
const shifted=(timestamp,delta)=>new Date(Date.parse(timestamp)+delta).toISOString()
const next={...bundled,date:shifted(bundled.date,week).slice(0,10),generatedAt:shifted(bundled.generatedAt,week)}
const now=Date.parse(next.generatedAt)

function setup(t,fetch) {
  t.mock.method(Date,'now',()=>now)
  return t.mock.method(globalThis,'fetch',fetch)
}

async function request(overrides={}) {
  const req={method:'GET',url:'/api/brief',headers:{cookie:'private',authorization:'private'},...overrides}
  const res={
    headers:{},
    setHeader(name,value){this.headers[name.toLowerCase()]=value},
    end(body){this.body=body}
  }
  await handler(req,res)
  return res
}

test('brief serves the latest publication without proxying request data',async t=>{
  const fetch=setup(t,()=>Response.json(next))
  const {statusCode,body,headers}=await request()
  assert.equal(statusCode,200)
  assert.deepEqual(JSON.parse(body),next)
  assert.equal(headers['x-finagent-source'],'github')
  assert.equal(headers['x-finagent-date'],next.date)
  assert.equal(headers['content-type'],'application/json; charset=utf-8')
  assert.equal(headers['x-content-type-options'],'nosniff')
  assert.equal(headers['vercel-cdn-cache-control'],'public, s-maxage=300, stale-while-revalidate=60')
  assert.equal(fetch.mock.callCount(),1)
  const [url,options]=fetch.mock.calls[0].arguments
  assert.equal(url,'https://raw.githubusercontent.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/finagent-reports/site/brief.json')
  assert.equal(options.redirect,'error')
  assert.equal(options.credentials,'omit')
  assert.equal(options.headers,undefined)
  assert.ok(options.signal instanceof AbortSignal)
  const head=await request({method:'HEAD'})
  assert.deepEqual(head.headers,headers)
  assert.equal(head.statusCode,200)
  assert.equal(head.body,undefined)
})

test('brief rejects invalid, out-of-pool, older, oversized or future publications',async t=>{
  const other=structuredClone(next)
  for(const rows of [other.facts,other.stocks]) {
    const id=Object.keys(other.stocks)[0]
    rows.sh699999=rows[id]
    delete rows[id]
  }
  const older={...bundled,date:shifted(bundled.date,-week).slice(0,10),generatedAt:next.generatedAt}
  let response
  setup(t,()=>response)
  for(response of [
    new Response(null,{status:502}),new Response('bad JSON'),
    Response.json({...next,summary:'<script>'}),Response.json(other),Response.json(older),
    Response.json({...next,generatedAt:shifted(next.generatedAt,300001)}),
    new Response(' '.repeat(65536)+JSON.stringify(next))
  ]) {
    const {statusCode,body,headers}=await request()
    assert.equal(statusCode,200)
    assert.equal(headers['x-finagent-source'],'bundled')
    assert.equal(headers['x-finagent-date'],bundled.date)
    assert.deepEqual(JSON.parse(body),bundled)
  }
})

test('brief falls back on a bounded timeout and fails closed if neither report is valid',async t=>{
  const timeout=t.mock.method(AbortSignal,'timeout',()=>AbortSignal.abort(new DOMException('private','TimeoutError')))
  setup(t,(_,options)=>options.signal.throwIfAborted())
  const archived=await request()
  assert.deepEqual(timeout.mock.calls[0].arguments,[3500])
  assert.equal(archived.headers['x-finagent-source'],'bundled')
  assert.deepEqual(JSON.parse(archived.body),bundled)
  Date.now.mock.mockImplementation(()=>Date.parse(bundled.generatedAt)-300001)
  const unavailable=await request()
  assert.equal(unavailable.statusCode,503)
  assert.equal(unavailable.headers['cache-control'],'no-store')
  assert.deepEqual(JSON.parse(unavailable.body),{error:'No verified report available'})
})

test('brief rejects other methods and query parameters before any upstream request',async t=>{
  const fetch=setup(t,()=>Response.json(next))
  for(const method of ['POST','PUT','DELETE','OPTIONS']) {
    const response=await request({method})
    assert.equal(response.statusCode,405)
    assert.equal(response.headers.allow,'GET, HEAD')
    assert.equal(response.headers['cache-control'],'no-store')
  }
  for(const input of [{url:'/api/brief?url=example'},{query:{date:next.date}}]) {
    const response=await request(input)
    assert.equal(response.statusCode,400)
    assert.equal(response.headers['cache-control'],'no-store')
  }
  assert.equal(fetch.mock.callCount(),0)
})

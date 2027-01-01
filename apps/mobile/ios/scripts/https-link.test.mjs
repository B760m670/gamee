import test from 'node:test'
import assert from 'node:assert/strict'
import { sendLink, startLink, LINK_URL } from '../utils/httpsLink.ts'
import { entryProblem } from '../utils/connectivity.ts'

const flush = () => new Promise(resolve => setImmediate(resolve))
const ok = () => Response.json({ rooms: [] })
test('one fixed origin, no credentials, caching or redirects', async () => {
  let calls = 0
  const reply = await sendLink(async (url, opts) => {
    calls++
    assert.equal(url, LINK_URL)
    assert.equal(new URL(url).protocol, 'https:')
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.cache, 'no-store')
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.method, 'POST')
    return ok()
  }, '{}', new AbortController().signal)
  assert.equal(calls, 1)
  assert.equal(reply.paired, false)
  for (const r of [new Response('{"rooms":[]}', {status: 302}), new Response('['),
    Response.json({rooms: [{}, {}, {}, {}]}), new Response(' '.repeat(140001) + '{"rooms":[]}'),
    new Response('{"rooms":[]}', {headers: {'Content-Length': '900000'}})]) {
    await assert.rejects(sendLink(async () => r, '{}', new AbortController().signal))
  }
})

test('pinned addresses suppress the entire session, including leave', async () => {
  const states=[]
  let calls = 0
  const stop = startLink(() => { calls++ }, () => { calls++ }, s => states.push(s), () => true)
  await flush()
  stop()
  assert.equal(calls, 0)
  assert.deepEqual(states, ['starting','manual'])
})

test('backgrounding aborts the poll, ignores stale replies and signs out only once', async () => {
  const requests=[], events=[], states=[]
  let resume
  const stop = startLink((url, req) => {
    requests.push(req)
    return req.body === 'end' ? Promise.resolve(ok()) : new Promise(resolve => {resume = resolve})
  }, (reply, end) => { events.push([reply,end]); return end ? 'end' : 'poll' },
  s => states.push(s), () => false)
  stop()
  stop()
  assert.ok(requests[0].signal.aborted)
  resume(ok())
  await flush()
  assert.deepEqual(events, [['', false], ['', true]])
  assert.deepEqual(states, ['starting'])
  assert.equal(requests.length, 2)
})

test('a ready HTTPS path does not require a public directory entry', () => {
  const network={directory:'empty',internetEnabled:true,connectedPeers:[]}
  assert.equal(entryProblem({...network,link:'ready'}),null)
  assert.ok(entryProblem({...network,link:'failed'}))
})

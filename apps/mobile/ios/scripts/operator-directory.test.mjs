import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextDirectoryDelay, refreshDirectory } from '../utils/operatorDirectory.ts'

const sources = ['https://a.example/peers', 'https://b.example/peers']
const active = () => new AbortController().signal

test('a failed source does not prevent a second one from supplying candidates', async () => {
  const calls = []
  const result = await refreshDirectory(async (url, init) => {
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    calls.push(url)
    return url === sources[0] ? new Response('unavailable', { status: 503 }) : new Response('peer')
  }, text => { assert.equal(text, 'peer'); return 1 }, active(), sources)
  assert.equal(result, 'ready')
  assert.deepEqual(calls, sources)
})

test('incomplete or hostile data cannot clear existing hints', async () => {
  for (const bad of [() => new Response('X'.repeat(8193)), () => new Response('a', { headers: { 'content-length': '99000' } }),
    () => new Response(Uint8Array.of(255)), () => new Response('x', { status: 206 }), () => { throw Error('unreachable') }]) {
    let count = 0
    const result = await refreshDirectory(bad, () => { count++; return 0 }, active(), sources)
    assert.equal(result, 'unavailable')
    assert.equal(count, 0)
  }
  assert.equal(await refreshDirectory(() => new Response('invalid'), () => { throw Error('rejected by Rust') }, active(), sources), 'unavailable')
})

test('no approved public operator is distinct from a network error', async () => {
  const seen = []
  assert.equal(await refreshDirectory(() => new Response('# v1\n'), value => {
    seen.push(value); return 0
  }, active(), sources), 'empty')
  assert.deepEqual(seen, [''])
  assert.ok(nextDirectoryDelay('unavailable', 0) < nextDirectoryDelay('unavailable', 1))
  assert.equal(nextDirectoryDelay('unavailable', 100), 900000)
})

test('switching accounts while downloading drops the old response', async () => {
  const previous = new AbortController()
  let updated = false
  const result = await refreshDirectory(async () => {
    previous.abort()
    return new Response('stale')
  }, () => { updated = true; return 1 }, previous.signal, sources)
  assert.equal(result, 'idle')
  assert.equal(updated, false)
})

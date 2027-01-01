import { test } from 'node:test'
import assert from 'node:assert/strict'
import { entryProblem, searchRecovery } from '../utils/connectivity.ts'
import { searchRows } from '../utils/homeRows.ts'

const offline = { account: 'one', peer: 'p', term: 'friend', connected: false, enabled: true, found: false, stage: 'offline' }
const online = { ...offline, connected: true }
const ticket = () => searchRecovery('one', 'p', 'friend', 1000)

test('explicit name lookup retries once on reconnect only after the prior attempt ended offline', () => {
  const retry = ticket()
  assert.equal(retry({ ...offline, stage: 'waiting' }, 1001), false)
  assert.equal(retry({ ...online, stage: 'looking' }, 4500), false)
  assert.equal(retry(offline, 61000), false)
  assert.equal(retry(online, 67000), true)
  assert.equal(retry(offline, 68000), false)
  assert.equal(retry(online, 69000), false)
})

test('no unsolicited retry, stale account, profile, consent, name, late or already resolved retry', () => {
  assert.equal(ticket()(online, 65000), false)
  for (const patch of [{ account: 'two' }, { term: 'different' }, { enabled: false }, { peer: 'q' }, { found: true }]) {
    const retry = ticket()
    retry(offline, 62000)
    assert.equal(retry({ ...online, ...patch }, 62500), false)
    assert.equal(retry(online, 63000), false)
  }
  const expired = ticket()
  expired(offline, 62000)
  assert.equal(expired(online, 122000), false)
})

test('no peers and an empty directory do not produce a definite missing-name result', () => {
  const snapshot = { connectedPeers: [], internetEnabled: true, directory: 'empty' }
  const title = entryProblem(snapshot)
  assert.ok(title)
  assert.equal(entryProblem({ ...snapshot, connectedPeers: ['contact'] }), null)
  assert.equal(entryProblem({ ...snapshot, internetEnabled: false }), null)
  assert.equal(entryProblem({ ...snapshot, directory: 'ready' }), null)
  const rows = searchRows({ entry: { title, hint: 'help' }, term: 'friend', stage: 'missing',
    matches: [], canSearch: true, discoverable: true, synced: true }, [], {}, [])
  assert.equal(rows[0].title, title)
  assert.ok(rows.some(r => r.id === 'network'))
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { contactLink, linkKey, publicKeyFromPath } from '../utils/contactLink.ts'

test('QR and pasted links preserve exactly the 32 public bytes', () => {
  for (let i = 0; i < 32; i++) {
    const { publicKey } = generateKeyPairSync('ed25519')
    const key = publicKey.export({ format: 'jwk' }).x
    const base64 = Buffer.from(key, 'base64url').toString('base64')
    const link = contactLink(base64)
    assert.equal(link, 'spiritchat://contact/v1/' + key)
    assert.equal(linkKey('  ' + link + '\n'), key)
    assert.equal(publicKeyFromPath(linkKey(link)), base64)
  }
})

test('old fingerprints, noncanonical keys and untrusted fields are rejected', () => {
  const link = contactLink(Buffer.alloc(32, 255).toString('base64'))
  for (const bad of [
    '', 'spiritchat://id/123456789012', 'https://example.org/' + link,
    link.replace('/v1/', '/v2/'), link.slice(0, -1), link.slice(0, -1) + 'x',
    link + '=', link + '/more', link + '?peerId=other', link + '#username',
  ]) assert.equal(linkKey(bad), null)
  for (const bad of [null, 1, [], ['abc'], '1234', 'A'.repeat(43) + '\n']) {
    assert.equal(publicKeyFromPath(bad), null)
  }
  assert.equal(contactLink(''), null)
})

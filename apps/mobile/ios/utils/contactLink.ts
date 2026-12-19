// Canonical unpadded base64url for 32 public bytes. The last two bits are
// padding. Reject aliases, extra path segments and any untrusted metadata.
const KEY = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/
const PREFIX = 'spiritchat://contact/v1/'

export function contactLink(publicKeyBase64: string): string | null {
  if (publicKeyBase64.length !== 44 || !publicKeyBase64.endsWith('=')) return null
  const key = publicKeyBase64.slice(0, -1).replace(/\+/g, '-').replace(/\//g, '_')
  return KEY.test(key) ? PREFIX + key : null
}

export function linkKey(input: string): string | null {
  const link = input.trim()
  const key = link.slice(PREFIX.length)
  return link.startsWith(PREFIX) && key.length === 43 && KEY.test(key) ? key : null
}

export function publicKeyFromPath(key: unknown): string | null {
  if (typeof key !== 'string' || key.length !== 43 || !KEY.test(key)) return null
  return key.replace(/-/g, '+').replace(/_/g, '/') + '='
}

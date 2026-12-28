// Canonical unpadded base64url for 32 public bytes. A route is an optional
// hint to a PUBLIC circuit relay. The destination is always derived from
// the key locally. No URL can name an alternate recipient or a local host.
const KEY = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/
const PREFIX = 'spiritchat://contact/v1/'
const RELAY_ID = /^(?:12D3KooW[1-9A-HJ-NP-Za-km-z]{44}|Qm[1-9A-HJ-NP-Za-km-z]{44})$/

function publicIp(family: string, host: string): boolean {
  if (family === 'ip4') {
    const parts = host.split('.')
    if (parts.length !== 4 || parts.some(p => !/^(?:0|[1-9]\d{0,2})$/.test(p) || Number(p) > 255)) return false
    const [a, b, c] = parts.map(Number)
    return a > 0 && a < 224 && a !== 10 && a !== 127 &&
      !(a === 100 && b >= 64 && b < 128) && !(a === 169 && b === 254) &&
      !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) &&
      !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) && !(a === 203 && b === 0 && c === 113)
  }
  if (family !== 'ip6' || !/^[23][0-9a-f]{3}:/.test(host) || /^(2001:db8:|2002:|2001:0:)/.test(host)) return false
  const sides = host.split('::')
  if (sides.length > 2) return false
  const fields = sides.flatMap(side => side === '' ? [] : side.split(':'))
  return fields.every(s => /^[0-9a-f]{1,4}$/.test(s)) && (sides.length === 2 ? fields.length < 8 : fields.length === 8)
}

export function relayAddress(via: unknown): string | null {
  if (typeof via !== 'string' || via.length > 128 || /[^A-Za-z0-9.:-]/.test(via)) return null
  const parts = via.split('-')
  const [family, host, transport, port, relay] = parts
  if (parts.length !== 5 || !publicIp(family, host) || !RELAY_ID.test(relay) ||
      !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) return null
  if (transport !== 'tcp' && transport !== 'quic' && transport !== 'wss') return null
  const address = transport === 'quic' ? 'udp/' + port + '/quic-v1'
    : 'tcp/' + port + (transport === 'wss' ? '/wss' : '')
  return '/' + family + '/' + host + '/' + address + '/p2p/' + relay + '/p2p-circuit'
}

export function invitationRoute(addresses: string[], ownId: string): string | null {
  if (!ownId) return null
  // A contact link has space for one route. Prefer an actual TLS reservation
  // on 443 over an earlier raw TCP/UDP address of the same relay.
  let fallback: string | null = null
  for (const address of addresses) {
    const match = /^\/(ip4|ip6)\/([^/]+)\/(tcp|udp)\/(\d+)(\/quic-v1|\/wss)?\/p2p\/([^/]+)\/p2p-circuit\/p2p\/([^/]+)$/.exec(address)
    if (!match) continue
    const [, family, host, transport, port, suffix, relay, target] = match
    if (target !== ownId || relay === ownId || (transport === 'udp') !== (suffix === '/quic-v1')) continue
    const kind = suffix === '/wss' ? 'wss' : transport === 'udp' ? 'quic' : 'tcp'
    const via = [family, host, kind, port, relay].join('-')
    if (!relayAddress(via)) continue
    if (kind === 'wss' && port === '443') return via
    fallback ??= via
  }
  return fallback
}

export function contactLink(publicKeyBase64: string, via?: string | null): string | null {
  if (publicKeyBase64.length !== 44 || !publicKeyBase64.endsWith('=')) return null
  const key = publicKeyBase64.slice(0, -1).replace(/\+/g, '-').replace(/\//g, '_')
  if (!KEY.test(key) || (via != null && !relayAddress(via))) return null
  return PREFIX + key + (via ? '?via=' + via : '')
}

export function linkKey(input: string): string | null {
  const link = input.trim()
  const key = link.slice(PREFIX.length, PREFIX.length + 43)
  if (!link.startsWith(PREFIX) || key.length !== 43 || !KEY.test(key)) return null
  const tail = link.slice(PREFIX.length + 43)
  return !tail || (tail.startsWith('?via=') && relayAddress(tail.slice(5))) ? key : null
}

export function linkRoute(input: string): string | null {
  return linkKey(input) ? input.trim().slice(PREFIX.length + 43 + 5) || null : null
}

export function publicKeyFromPath(key: unknown): string | null {
  if (typeof key !== 'string' || key.length !== 43 || !KEY.test(key)) return null
  return key.replace(/-/g, '+').replace(/_/g, '/') + '='
}

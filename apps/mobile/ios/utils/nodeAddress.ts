// A node QR represents a single direct address, never a contact or a URL.
// Rust validates the whole list again when it is explicitly saved.
const DIRECT = /^\/(ip4|ip6)\/([0-9a-f.:]+)\/(tcp|udp)\/([1-9]\d{0,4})(\/quic-v1|\/wss)?\/p2p\/(12D3KooW[1-9A-HJ-NP-Za-km-z]{44})$/

function unicast(family: string, host: string) {
  if (family === 'ip4') {
    const parts = host.split('.')
    if (parts.length !== 4 || parts.some(p => !/^(0|[1-9]\d{0,2})$/.test(p) || Number(p) > 255)) return false
    const [a, b] = parts.map(Number)
    return a > 0 && a < 224 && a !== 127 && !(a === 169 && b === 254)
  }
  const sides = host.split('::')
  const fields = sides.flatMap(s => s === '' ? [] : s.split(':'))
  if (sides.length > 2 || (sides.length === 2 ? fields.length >= 8 : fields.length !== 8) ||
      fields.some(f => !/^[a-f0-9]{1,4}$/.test(f))) return false
  // Accept global or unique-local IPv6. A scanner on a different phone
  // cannot use the operator's loopback, link-local or IPv4-mapped address.
  return /^(?:[23][a-f0-9]{3}|f[cd][a-f0-9]{2}):/.test(host)
}

function directMatch(value: unknown) {
  const match = typeof value === 'string' && value.length <= 512 && !/\s/.test(value)
    ? DIRECT.exec(value) : null
  if (!match || !unicast(match[1], match[2]) || (match[3] === 'udp') !== (match[5] === '/quic-v1') ||
      Number(match[4]) > 65535) return null
  return match
}

// Only offer direct listeners. A reservation belongs to a different relay.
export function volunteerAddresses(listeners: string[], peerId: string): string[] {
  const paths = new Set<string>()
  for (const listener of listeners) {
    const address = listener + '/p2p/' + peerId
    if (directMatch(address)) paths.add(address)
  }
  return [...paths]
}

export function appendNodeQr(draft: string, value: unknown, ownId: string) {
  const entries = draft.split(/\s+/).filter(Boolean)
  const match = directMatch(value)
  if (!match || match[6] === ownId) {
    throw new Error('Выберите адрес другого узла в SpiritChat или Spirit Node и повторите сканирование.')
  }
  if (entries.includes(match[0])) throw new Error('Этот адрес уже есть в списке.')
  if (entries.length >= 32) throw new Error('Можно сохранить до 32 адресов.')
  return [...entries, match[0]].join('\n')
}

export function entryPointStatus(addresses: string[], connected: string[], syncedPeers: string[]) {
  const ids = [...new Set(addresses.map(a => a.split('/p2p/').pop()).filter((id): id is string => !!id))]
  const online = ids.filter(id => connected.includes(id))
  return { total: ids.length, connected: online.length, compatible: online.filter(id => syncedPeers.includes(id)).length }
}

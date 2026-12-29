import type { Conversation } from '../store/chat'
import type { Contact } from '../store/contacts'
import type { GroupInfo } from '../store/groups'

export function formatWhen(epochMs: number): string {
  if (!epochMs) return ''
  const d = new Date(epochMs)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  if (sameDay) {
    return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
  }
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) return 'Вчера'
  return `${d.getDate().toString().padStart(2, '0')}.${(d.getMonth() + 1).toString().padStart(2, '0')}`
}

export interface HomeRow {
  kind: 'requests' | 'chat' | 'group' | 'contact'
  id: string
  title: string
  subtitle?: string
  initials?: string
  time?: string
  avatar?: string
}

function identity(peer: Contact | Conversation) {
  return {
    id: peer.peerId,
    title: peer.peerUsername ? '@' + peer.peerUsername : peer.peerFingerprint,
    initials: peer.peerUsername || '',
  }
}

// Project display data only. Resolve actions against current account state.
// Request previews and contact keys must not enter the native inbox.
export function inboxRows(items: Conversation[], groups: GroupInfo[], requests: number): HomeRow[] {
  const rows: HomeRow[] = []
  if (requests) rows.push({ kind: 'requests', id: 'inbox', title: 'Запросы на переписку', time: String(requests) })
  for (const group of groups) rows.push({ kind: 'group', id: group.groupId, title: group.name })
  for (const item of items) {
    rows.push({ kind: 'chat', ...identity(item), subtitle: item.lastMessageText.slice(0, 256),
      time: formatWhen(item.lastMessageAt) })
  }
  return rows
}

export function contactRows(items: Contact[]): HomeRow[] {
  return items.map(peer => ({ kind: 'contact', ...identity(peer),
    subtitle: peer.peerUsername ? peer.peerFingerprint : '' }))
}

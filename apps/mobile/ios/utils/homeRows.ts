import type { FoundUser } from '../hooks/useUsernameSearch'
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
  kind: 'requests' | 'chat' | 'group' | 'contact' | 'pending' | 'saved' | 'room' | 'found' | 'note' | 'section' | 'button'
  busy?: boolean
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

export function requestRows(requests: Conversation[], busyPeer: string | null): HomeRow[] {
  if (!requests.length) return []
  return [
    { kind: 'note', id: 'info', title: 'Запрос можно открыть до принятия.',
      subtitle: 'В списке чатов он появится только после вашего согласия.' },
    ...requests.map((c): HomeRow => ({
      kind: 'pending', ...identity(c), time: formatWhen(c.lastMessageAt),
      subtitle: c.lastMessageText.slice(0, 256), busy: busyPeer === c.peerId,
    })),
  ]
}

export interface DirectoryQuery {
  term: string
  account: string
  link: 'valid' | 'invalid' | null
  matches: FoundUser[]
  self: boolean
  loading: boolean
  error: string | null
  invalid: boolean
  checking: boolean
  discoverable: boolean
  synced: boolean
  entry?: { title: string; hint: string }
  canSearch: boolean
  stage: string
  progress?: string
}

// This index is local. It never searches message bodies or exposes pending
// requests, device keys or group membership. A cached name is not proof of
// the current ledger owner, so the two sections must stay distinguishable.
export function searchRows(q: DirectoryQuery, chats: Conversation[], contacts: Record<string, Contact>, groups: GroupInfo[]): HomeRow[] {
  const rows: HomeRow[] = []
  const note = (title: string, subtitle = '', busy = false) => rows.push({ kind: 'note', id: 'status', title, subtitle, busy })
  const button = (id: string, title: string) => rows.push({ kind: 'button', id, title })
  if (q.account) rows.push({ kind: 'section', id: 'account', title: 'Аккаунт · ' + q.account })
  if (q.link) {
    if (q.link === 'valid') button('inspect', 'Посмотреть контакт')
    else note('Ссылка неполная', 'Вставьте ссылку целиком или отсканируйте QR-код.')
    button('qr', 'Открыть QR-код')
    return rows
  }

  const seen = new Set(q.matches.map(m => m.peerId))
  if (q.self) {
    note('@' + q.term + ' — это вы')
    if (q.account) button('accounts', 'Переключить аккаунт')
  } else if (q.matches.length) {
    rows.push({ kind: 'section', id: 'exact', title: 'По имени' })
    for (const hit of q.matches) {
      rows.push({ kind: 'found', id: hit.peerId, title: '@' + hit.username,
        subtitle: hit.fingerprint, initials: hit.username })
    }
  }

  const local: HomeRow[] = []
  const digits = q.term.replace(/\s/g, '')
  const numeric = /^\d+$/.test(digits)
  if (q.term && q.term.length <= 256) {
    for (const peer of [...Object.values(contacts), ...chats]) {
      if (seen.has(peer.peerId) || ('lastMessageAt' in peer && peer.accepted !== true && !contacts[peer.peerId])) continue
      const matches = peer.peerUsername?.toLowerCase().includes(q.term)
        || (numeric && peer.peerFingerprint.replace(/\s/g, '').includes(digits))
      if (!matches) continue
      seen.add(peer.peerId)
      local.push({ kind: 'saved', ...identity(peer), subtitle: peer.peerUsername ? peer.peerFingerprint : contacts[peer.peerId] ? 'Контакт' : 'Чат' })
    }
    for (const g of groups) {
      if (g.name.toLowerCase().includes(q.term)) local.push({ kind: 'room', id: g.groupId, title: g.name, subtitle: 'Группа' })
    }
  }
  if (local.length) {
    rows.push({ kind: 'section', id: 'local', title: 'На устройстве' }, ...local)
  }
  if (q.self || q.matches.length) return rows
  if (q.invalid) {
    if (!local.length) note('Поиск по имени', q.term.length < 5 ? 'Введите не менее 5 символов.' : q.error ?? '')
    return rows
  }
  if (q.loading || q.checking) {
    note(q.checking ? q.progress || 'Идёт поиск…' : 'Проверяем имя…', '', true)
    return rows
  }
  if (q.error) {
    note(q.error)
    button('retry', 'Проверить ещё раз')
    return rows
  }
  if (!q.canSearch) {
    note('Подключаемся к сети…', 'Поиск по сохранённым контактам уже доступен.')
    button('network', 'Проверить подключение')
    return rows
  }
  if (q.entry) {
    note(q.entry.title, q.entry.hint)
  } else if (!local.length || q.stage) {
    const title = q.stage === 'offline' ? 'Нет связи с сетью' : q.stage === 'unreachable' ? 'Устройство не отвечает'
      : !q.synced && !q.stage ? 'Имя пока не проверено' : 'Имя пока не найдено'
    const hint = q.stage === 'offline' || q.stage === 'unreachable' ? 'Попробуйте позже или обменяйтесь QR-кодами.'
      : q.progress || (!q.synced ? 'Список имён ещё синхронизируется.' : 'Проверьте написание имени.')
    note(title, hint)
  }
  if (q.discoverable) {
    rows.push({ kind: 'note', id: 'privacy', title: 'При поиске через интернет другие участники могут узнать, кого вы ищете.' })
  }
  button('internet', q.discoverable ? 'Искать через интернет' : 'Включить поиск через интернет')
  if (q.entry || q.stage === 'offline' || q.stage === 'unreachable') button('network', 'Проверить подключение')
  if (!local.length) button('qr', 'Открыть QR-код')
  return rows
}

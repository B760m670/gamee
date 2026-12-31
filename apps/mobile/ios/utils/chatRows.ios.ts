import type { ChatMedia, ChatMessage } from '../store/chat'

export const pageSize = 80

export const receipts = {
  sending: ['Отправляется', 'Передаём сообщение…'],
  queued: ['В очереди', 'Сообщение сохранено на этом устройстве и ждёт отправки.'],
  relayAccepted: ['Передано дальше', 'Устройство собеседника ещё не подтвердило получение.'],
  peerAccepted: ['Получено устройством', 'Устройство собеседника приняло сообщение. Статус прочтения неизвестен.'],
  sent: ['Отправлено', 'Подтверждения получения нет.'],
} as const

const two = (n: number) => String(n).padStart(2, '0')
const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря']

// Old records can have the same localId, especially simultaneous group posts.
// The ordinal is stable when prepending older pages. Native actions carry only
// this token, never a path that JS would trust as a media source.
export function chatPage(history: readonly ChatMessage[], start: number | null,
  resolve: (media: ChatMedia) => string, today = new Date()) {
  // Keep the most recent page open for appends. Adjacent windows overlap
  // by at least 80 rows so UIKit can restore the item being read.
  const tail = Math.max(0, Math.floor(history.length / pageSize) - 1) * pageSize
  const offset = Math.max(0, Math.min(start ?? tail, tail))
  const end = Math.min(history.length, offset + 2 * pageSize)
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  let previous = ''
  let sender = ''
  let run = 0
  const byId = new Map<string, ChatMessage>()
  const rows = history.slice(offset, end).map((m, i) => {
    const date = new Date(m.at)
    const key = date.toDateString()
    const day = previous === key ? '' : key === today.toDateString() ? 'Сегодня'
      : key === yesterday.toDateString() ? 'Вчера'
      : [date.getDate(), months[date.getMonth()], date.getFullYear() === today.getFullYear() ? '' : date.getFullYear()].join(' ').trim()
    previous = key
    const id = (offset + i) + '/' + m.localId
    byId.set(id, m)
    const media = m.media
    const path = media ? resolve(media) : ''
    const kind = !media ? 'text' : !path ? 'missing' : media.mime.startsWith('image/') ? 'photo'
      : media.mime.startsWith('video/') ? 'video' : media.mime.startsWith('audio/') ? 'voice' : 'file'
    const seconds = Math.max(0, Math.round((media?.durationMs ?? 0) / 1000))
    const next = (m as ChatMessage & { senderPeerId?: string }).senderPeerId ?? ''
    if (sender !== next) { run++; sender = next }
    return {
      id, time: two(date.getHours()) + ':' + two(date.getMinutes()), day,
      outgoing: m.outgoing, status: m.outgoing ? m.status : '',
      detail: m.outgoing ? receipts[m.status]?.[0] ?? '' : '',
      kind, sender: String(run),
      text: kind === 'missing' ? 'Файл больше не доступен на устройстве' : m.text,
      preview: kind === 'photo' || kind === 'video' ? path : '',
      duration: kind === 'voice' ? Math.floor(seconds / 60) + ':' + two(seconds % 60) : '',
    }
  })
  return { rows, byId, offset, newer: end < history.length, next: offset + pageSize >= tail ? null : offset + pageSize }
}

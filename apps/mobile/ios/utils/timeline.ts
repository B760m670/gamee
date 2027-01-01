import type { ChatMessage } from '../store/chat'

// History is chronological on disk and in Zustand. An inverted list requests
// the most recent item at index 0. Keep the original array and row identities.
export function newestFirst(messages: readonly ChatMessage[], index: number) {
  return messages[messages.length - 1 - index]
}

export function messageCount(messages: readonly ChatMessage[]) {
  return messages.length
}

export type Tail = { count: number; lastId?: string; ready: boolean }

export function appendedTo(previous: Tail, messages: readonly ChatMessage[], ready: boolean) {
  if (!ready || !previous.ready || messages.length <= previous.count) return false
  // Don't animate loading a different history or revealing an older message.
  return previous.count === 0 || messages[previous.count - 1].localId === previous.lastId
}

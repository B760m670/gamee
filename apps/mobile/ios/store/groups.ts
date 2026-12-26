import { create } from 'zustand'
import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  chatCreateGroup,
  chatSendGroupMessage,
  chatSendGroupMedia,
  chatAddGroupMember,
  chatRemoveGroupMember,
  VOICE_MIME,
  type ChatEvent,
} from '../modules/spiritchat-crypto-core'
import type { ChatMessage } from './chat'
import { mediaLabel, receivedMedia } from './chat'

/**
 * A group message reuses `ChatMessage`'s exact shape (so `MessageBubble`
 * needs no changes to render one) plus `senderPeerId`, since — unlike a
 * 1:1 conversation, which only ever has one "other" party — an incoming
 * group message needs to say *which* member sent it.
 */
export interface GroupMessage extends ChatMessage {
  senderPeerId: string
}

export interface GroupInfo {
  groupId: string
  name: string
  /** Every *other* member — never this device's own peer id, mirroring `GroupStore.Session.members` on the native side. */
  members: string[]
}

// Namespaced by this device's own active fingerprint, the same pattern
// store/chat.ts already uses.
const groupsKey = (myFingerprint: string) => `groups.${myFingerprint}.list`
const groupMessagesKey = (myFingerprint: string, groupId: string) => `groups.${myFingerprint}.messages.${groupId}`

interface GroupState {
  myFingerprint: string
  myPeerId: string
  /** Every group this device currently participates in — what a groups list renders. Keyed by groupId. */
  groups: Record<string, GroupInfo>
  /** Message history per group, keyed by groupId — loaded lazily by `openGroup`, not all at once. */
  messages: Record<string, GroupMessage[]>

  loadForFingerprint: (myFingerprint: string, myPeerId: string) => Promise<void>
  reset: () => void
  openGroup: (groupId: string) => Promise<GroupMessage[]>
  /** Every named member must already be an existing 1:1 contact — see `chatCreateGroup`'s own doc comment. Returns the new group's id, or `null` if `name`/`memberPeerIds` were empty. */
  createGroup: (name: string, memberPeerIds: string[]) => string | null
  sendMessage: (groupId: string, text: string) => void
  /** Sends a recorded voice note to every group member. */
  sendVoice: (groupId: string, fileUri: string, durationMs: number) => void
  /** Sends a photo or video to every group member. `mime` drives how the bubble renders it. */
  sendMedia: (groupId: string, fileUri: string, mime: string, filename: string | null, durationMs: number | null) => void
  /** `newMemberPeerId` must already be an existing 1:1 contact — see `chatAddGroupMember`'s own doc comment. */
  addMember: (groupId: string, newMemberPeerId: string) => void
  removeMember: (groupId: string, memberToRemove: string) => void
  handleChatEvent: (event: ChatEvent) => void
}

async function persistGroups(myFingerprint: string, groups: Record<string, GroupInfo>) {
  await AsyncStorage.setItem(groupsKey(myFingerprint), JSON.stringify(Object.values(groups)))
}

async function persistGroupMessages(myFingerprint: string, groupId: string, messages: GroupMessage[]) {
  await enqueueBackgroundWrite(myFingerprint, () => AsyncStorage.setItem(groupMessagesKey(myFingerprint, groupId), JSON.stringify(messages)))
}

// Serializes read-modify-write cycles per fingerprint for events arriving
// on an account that isn't on screen — mirrors store/chat.ts's own
// background routing exactly (see the comment there for why this exists).
const backgroundWrites: Record<string, Promise<void>> = {}
function enqueueBackgroundWrite(fingerprint: string, op: () => Promise<void>) {
  const prev = backgroundWrites[fingerprint] ?? Promise.resolve()
  backgroundWrites[fingerprint] = prev.then(op).catch(() => {})
  return backgroundWrites[fingerprint]
}

async function applyGroupEventForInactive(fingerprint: string, event: ChatEvent) {
  const rawGroups = await AsyncStorage.getItem(groupsKey(fingerprint))
  const groups: GroupInfo[] = rawGroups ? JSON.parse(rawGroups) : []

  if (event.type === 'groupInvited') {
    const info: GroupInfo = { groupId: event.groupId, name: event.name, members: event.members }
    const next = [...groups.filter(g => g.groupId !== event.groupId), info]
    await AsyncStorage.setItem(groupsKey(fingerprint), JSON.stringify(next))
    return
  }

  if (event.type === 'groupMessageReceived' || (event.type === 'mediaReceived' && event.groupId)) {
    const key = groupMessagesKey(fingerprint, event.groupId!)
    const raw = await AsyncStorage.getItem(key)
    const list: GroupMessage[] = raw ? JSON.parse(raw) : []
    list.push(groupMessage(event))
    await AsyncStorage.setItem(key, JSON.stringify(list))
    return
  }

  if (event.type === 'groupMemberAdded' || event.type === 'groupMemberRemoved') {
    const group = groups.find(g => g.groupId === event.groupId)
    if (!group) return
    const members = event.type === 'groupMemberAdded'
      ? (group.members.includes(event.memberPeerId) ? group.members : [...group.members, event.memberPeerId])
      : group.members.filter(m => m !== event.memberPeerId)
    const next = groups.map(g => (g.groupId === event.groupId ? { ...g, members } : g))
    await AsyncStorage.setItem(groupsKey(fingerprint), JSON.stringify(next))
  }
}

function groupMessage(event: Extract<ChatEvent, { type: 'groupMessageReceived' | 'mediaReceived' }>): GroupMessage {
  if (event.type === 'mediaReceived') return { ...receivedMedia(event), senderPeerId: event.peerId }
  return {
    localId: `in-${event.groupId}-${event.senderPeerId}-${event.at}`,
    senderPeerId: event.senderPeerId, outgoing: false, text: event.plaintext,
    at: event.at * 1000, status: 'sent',
  }
}

let accountLoad = 0

export const useGroupStore = create<GroupState>((set, get) => ({
  myFingerprint: '',
  myPeerId: '',
  groups: {},
  messages: {},

  // Loads this identity's own group list — call once bootstrap knows
  // which fingerprint/peerId is active, and again on every account
  // switch, since a different fingerprint means an entirely different,
  // namespaced set of groups (mirrors store/chat.ts's own loadForFingerprint).
  loadForFingerprint: async (myFingerprint, myPeerId) => {
    const token = ++accountLoad
    if (get().myFingerprint === myFingerprint) return
    let raw: string | null
    let pending: Promise<void> | undefined
    do {
      pending = backgroundWrites[myFingerprint]
      if (pending) await pending
      raw = await AsyncStorage.getItem(groupsKey(myFingerprint))
      if (accountLoad !== token) return
    } while (pending !== backgroundWrites[myFingerprint])
    const list: GroupInfo[] = raw ? JSON.parse(raw) : []
    const byId = Object.fromEntries(list.map(g => [g.groupId, g]))
    set({ myFingerprint, myPeerId, groups: byId, messages: {} })
  },

  reset: () => {
    accountLoad++
    set({ myFingerprint: '', myPeerId: '', groups: {}, messages: {} })
  },

  openGroup: async (groupId) => {
    const account = get().myFingerprint
    await backgroundWrites[account]
    if (!account || get().myFingerprint !== account) return []
    const existing = get().messages[groupId]
    if (existing) return existing
    const raw = await AsyncStorage.getItem(groupMessagesKey(get().myFingerprint, groupId))
    if (get().myFingerprint !== account) return []
    if (get().messages[groupId]) return get().messages[groupId]
    const list: GroupMessage[] = raw ? JSON.parse(raw) : []
    set(state => ({ messages: { ...state.messages, [groupId]: list } }))
    return list
  },

  createGroup: (name, memberPeerIds) => {
    const trimmed = name.trim()
    if (!trimmed || memberPeerIds.length === 0) return null
    const groupId = chatCreateGroup(trimmed, memberPeerIds)
    const info: GroupInfo = { groupId, name: trimmed, members: memberPeerIds }
    const myFingerprint = get().myFingerprint
    const nextGroups = { ...get().groups, [groupId]: info }
    set({ groups: nextGroups })
    persistGroups(myFingerprint, nextGroups).catch(() => {})
    return groupId
  },

  // Renders immediately with `status: 'sent'` — delivery is durable and
  // retried on reconnect on the native side (see chatSendGroupMessage's
  // own doc comment) the same way 1:1 messages are, but there's no
  // single per-member delivery event to reflect back into one message's
  // status the way store/chat.ts's `sendMessage` does, since one group
  // message fans out to several members independently.
  sendMessage: (groupId, text) => {
    const trimmed = text.trim()
    if (!trimmed) return
    const localId = chatSendGroupMessage(groupId, trimmed)
    const at = Date.now()
    const message: GroupMessage = { localId, senderPeerId: get().myPeerId, outgoing: true, text: trimmed, at, status: 'sent' }
    const myFingerprint = get().myFingerprint
    const nextMessages = [...(get().messages[groupId] ?? []), message]
    set(state => ({ messages: { ...state.messages, [groupId]: nextMessages } }))
    persistGroupMessages(myFingerprint, groupId, nextMessages).catch(() => {})
  },

  sendVoice: (groupId, fileUri, durationMs) => {
    get().sendMedia(groupId, fileUri, VOICE_MIME, null, durationMs)
  },

  sendMedia: (groupId, fileUri, mime, filename, durationMs) => {
    const { localId, localPath, totalSize } = chatSendGroupMedia(groupId, fileUri, mime, filename, durationMs)
    const at = Date.now()
    const message: GroupMessage = {
      localId, senderPeerId: get().myPeerId, outgoing: true,
      text: mediaLabel(mime),
      media: { localPath, mime, filename, durationMs, totalSize },
      at, status: 'sent',
    }
    const myFingerprint = get().myFingerprint
    const nextMessages = [...(get().messages[groupId] ?? []), message]
    set(state => ({ messages: { ...state.messages, [groupId]: nextMessages } }))
    persistGroupMessages(myFingerprint, groupId, nextMessages).catch(() => {})
  },

  addMember: (groupId, newMemberPeerId) => {
    chatAddGroupMember(groupId, newMemberPeerId)
  },

  removeMember: (groupId, memberToRemove) => {
    chatRemoveGroupMember(groupId, memberToRemove)
  },

  // Routes every `onChatEvent` from the native side (see app/_layout.tsx,
  // which feeds the same event stream to both this store and
  // store/chat.ts) — ignores anything that isn't a group event, the same
  // way store/chat.ts ignores these two.
  handleChatEvent: (event) => {
    const myFingerprint = get().myFingerprint

    const isGroupMedia = event.type === 'mediaReceived' && !!event.groupId
    if (
      event.type !== 'groupInvited' &&
      event.type !== 'groupMessageReceived' &&
      event.type !== 'groupMemberAdded' &&
      event.type !== 'groupMemberRemoved' &&
      !isGroupMedia
    ) return

    if (event.selfFingerprint && event.selfFingerprint !== myFingerprint) {
      const origin = event.selfFingerprint
      enqueueBackgroundWrite(origin, () => applyGroupEventForInactive(origin, event))
      return
    }
    if (!myFingerprint) return

    if (event.type === 'mediaReceived' || event.type === 'groupMessageReceived') {
      const id = event.groupId
      if (!id) return
      if (!get().messages[id]) {
        // Load prior history before appending, even for an unopened group.
        enqueueBackgroundWrite(myFingerprint, async () => {
          const raw = await AsyncStorage.getItem(groupMessagesKey(myFingerprint, id))
          if (get().myFingerprint !== myFingerprint) return applyGroupEventForInactive(myFingerprint, event)
          if (!get().messages[id]) {
            const history: GroupMessage[] = raw ? JSON.parse(raw) : []
            set(state => ({ messages: { ...state.messages, [id]: history } }))
          }
          get().handleChatEvent(event)
        })
        return
      }
      const nextMessages = [...get().messages[id], groupMessage(event)]
      set(state => ({ messages: { ...state.messages, [id]: nextMessages } }))
      persistGroupMessages(myFingerprint, id, nextMessages).catch(() => {})
      return
    }

    if (event.type === 'groupInvited') {
      const info: GroupInfo = { groupId: event.groupId, name: event.name, members: event.members }
      const nextGroups = { ...get().groups, [event.groupId]: info }
      set({ groups: nextGroups })
      persistGroups(myFingerprint, nextGroups).catch(() => {})
      return
    }

    if (event.type === 'groupMemberAdded') {
      const group = get().groups[event.groupId]
      if (!group || group.members.includes(event.memberPeerId)) return
      const nextGroups = { ...get().groups, [event.groupId]: { ...group, members: [...group.members, event.memberPeerId] } }
      set({ groups: nextGroups })
      persistGroups(myFingerprint, nextGroups).catch(() => {})
      return
    }

    if (event.type === 'groupMemberRemoved') {
      const group = get().groups[event.groupId]
      if (!group) return
      const nextGroups = { ...get().groups, [event.groupId]: { ...group, members: group.members.filter(m => m !== event.memberPeerId) } }
      set({ groups: nextGroups })
      persistGroups(myFingerprint, nextGroups).catch(() => {})
    }
  },
}))

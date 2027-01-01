import { themedStyles } from '../../store/appearance'
import { useMemo, useState } from 'react'
import { View, Text, TextInput, FlatList, Pressable, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { PeerAvatar } from '../../components/PeerAvatar'
import { useChatStore, type Conversation } from '../../store/chat'
import { useGroupStore } from '../../store/groups'

/**
 * Members are picked from existing 1:1 conversations only — a group
 * control message piggybacks on an *existing* pairwise session (see
 * `chatCreateGroup`'s own doc comment), so anyone not already a contact
 * can't be added here yet.
 */
export default function NewGroupScreen() {
  const { s, colors } = useStyles()
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const conversations = useChatStore(s => s.conversations)
  const createGroup = useGroupStore(s => s.createGroup)

  const [name, setName] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const contacts = useMemo(() => Object.values(conversations), [conversations])
  const canCreate = name.trim().length > 0 && selected.size > 0

  function toggle(peerId: string) {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(peerId)) next.delete(peerId)
      else next.add(peerId)
      return next
    })
  }

  function handleCreate() {
    if (!canCreate) return
    const groupId = createGroup(name, Array.from(selected))
    if (groupId) router.replace({ pathname: '/group/[groupId]', params: { groupId } })
    else router.back()
  }

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Pressable onPress={() => router.back()} hitSlop={8}>
          <Text style={s.cancel}>Отмена</Text>
        </Pressable>
        <Text style={s.title}>Новая группа</Text>
        <Pressable onPress={handleCreate} disabled={!canCreate} hitSlop={8}>
          <Text style={[s.create, !canCreate && s.createOff]}>Создать</Text>
        </Pressable>
      </View>

      <View style={s.nameRow}>
        <TextInput
          style={s.nameInput}
          value={name}
          onChangeText={setName}
          placeholder="Название группы"
          placeholderTextColor={colors.muted}
        />
      </View>

      <Text style={s.sectionHeader}>Участники</Text>
      <FlatList
        data={contacts}
        keyExtractor={(c: Conversation) => c.peerId}
        contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
        renderItem={({ item }) => {
          const isSelected = selected.has(item.peerId)
          const title = item.peerUsername ? `@${item.peerUsername}` : item.peerFingerprint
          return (
            <Pressable style={s.row} onPress={() => toggle(item.peerId)}>
              <PeerAvatar peerId={item.peerId} size={44} username={item.peerUsername ?? undefined} />
              <Text style={s.rowTitle} numberOfLines={1}>{title}</Text>
              <Ionicons
                name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
                size={22}
                color={isSelected ? colors.primary : colors.muted}
              />
            </Pressable>
          )
        }}
        ListEmptyComponent={
          <View style={s.empty}>
            <Text style={s.emptyText}>Сначала напишите кому-нибудь — группу можно создать только с существующими собеседниками.</Text>
          </View>
        }
      />
    </View>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },

  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.separator,
  },
  title:     { color: colors.text, fontSize: 16, fontWeight: '600' },
  cancel:    { color: colors.muted, fontSize: 16 },
  create:    { color: colors.accent, fontSize: 16, fontWeight: '600' },
  createOff: { color: colors.muted },

  nameRow: { paddingHorizontal: 16, paddingVertical: 12 },
  nameInput: {
    color: colors.text, fontSize: 17, backgroundColor: colors.card,
    borderRadius: 12, paddingHorizontal: 14, height: 46,
  },

  sectionHeader: {
    color: colors.muted, fontSize: 13, fontWeight: '600',
    paddingHorizontal: 16, paddingTop: 8, paddingBottom: 6,
    textTransform: 'uppercase',
  },

  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingHorizontal: 16, paddingVertical: 8,
  },
  rowTitle: { flex: 1, color: colors.text, fontSize: 16 },

  empty:     { paddingHorizontal: 32, paddingTop: 40 },
  emptyText: { color: colors.muted, fontSize: 14, textAlign: 'center', lineHeight: 20 },
}))

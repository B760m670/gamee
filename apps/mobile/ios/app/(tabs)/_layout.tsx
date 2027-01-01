import { themedStyles } from '../../store/appearance'
import { View, StyleSheet } from 'react-native'
import { NativeTabs } from 'expo-router/unstable-native-tabs'

export const unstable_settings = { initialRouteName: 'messages' }

export default function TabsLayout() {
  const { s: styles, colors } = useStyles()
  return (
    <View style={styles.root}>
      <NativeTabs tintColor={colors.accent} labelVisibilityMode="labeled" indicatorColor={colors.pressed}>
        <NativeTabs.Trigger name="contacts" contentStyle={{ backgroundColor: colors.background }}>
          <NativeTabs.Trigger.Icon md="group" sf={{ default: 'person.2', selected: 'person.2.fill' }} />
          <NativeTabs.Trigger.Label>Контакты</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>

        <NativeTabs.Trigger name="calls" contentStyle={{ backgroundColor: colors.background }}>
          <NativeTabs.Trigger.Icon md="call" sf={{ default: 'phone', selected: 'phone.fill' }} />
          <NativeTabs.Trigger.Label>Звонки</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>

        <NativeTabs.Trigger name="messages" contentStyle={{ backgroundColor: colors.background }}>
          <NativeTabs.Trigger.Icon md="chat" sf={{ default: 'message', selected: 'message.fill' }} />
          <NativeTabs.Trigger.Label>Чаты</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>

        <NativeTabs.Trigger name="settings" contentStyle={{ backgroundColor: colors.background }}>
          <NativeTabs.Trigger.Icon md="settings" sf={{ default: 'gearshape', selected: 'gearshape.fill' }} />
          <NativeTabs.Trigger.Label>Настройки</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>
      </NativeTabs>
    </View>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({ root: { flex: 1, backgroundColor: colors.background } }))

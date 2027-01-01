import { create } from 'zustand'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { Alert } from 'react-native'

// One preference per install, separate from identities and recovery material.
export type Mode = 'dark' | 'light'
const key = 'spirit.appearance.v1'
type AppearanceState = { mode: Mode; ready: boolean }

export const useAppearance = create<AppearanceState>(() => ({ mode: 'dark', ready: false }))
let writes = Promise.resolve()
let revision = 0

export async function restoreAppearance() {
  const start = revision
  try {
    const value = await AsyncStorage.getItem(key)
    if (start === revision && !useAppearance.getState().ready) {
      useAppearance.setState({ mode: value === 'light' ? 'light' : 'dark', ready: true })
    }
  } catch {
    useAppearance.setState({ ready: true })
  }
}

export function chooseAppearance(mode: Mode) {
  const id = ++revision
  useAppearance.setState({ mode, ready: true })
  // Serialize taps so a slow write cannot undo a more recent selection.
  writes = writes.then(() => AsyncStorage.setItem(key, mode)).catch(() => {
    if (revision === id) Alert.alert('Не удалось сохранить тему', 'Она изменится только до перезапуска.')
  })
  return writes
}

const dark = {
  mode: 'dark' as Mode, background: '#000000', grouped: '#000000', card: '#1c1c1e', panel: '#111114',
  field: '#27272a', pressed: '#343437', separator: '#3e3e42', text: '#ffffff', secondary: '#a1a1aa',
  muted: '#92929c', accent: '#4597ff', primary: '#1367d1', disabled: '#1a3d7a', warning: '#ffb64c',
  danger: '#ff827d', errorPanel: '#361d20', success: '#4ade80', notice: '#141d2b', onAccent: '#ffffff',
  bubble: '#2167d2', glass: 'rgba(32,32,36,0.93)', track: '#39393d',
}
const light: typeof dark = {
  mode: 'light', background: '#ffffff', grouped: '#f2f2f7', card: '#f1f2f6', panel: '#f2f3f8',
  field: '#e6e8ee', pressed: '#dde4ef', separator: '#d4d7df', text: '#10131a', secondary: '#545a66',
  muted: '#626873', accent: '#005fc5', primary: '#0867d4', disabled: '#9eb7d6', warning: '#925000',
  danger: '#bd2828', errorPanel: '#fff0ef', success: '#107344', notice: '#e7f1ff', onAccent: '#ffffff',
  bubble: '#1066cc', glass: 'rgba(245,246,249,0.95)', track: '#d5d8df',
}

export const palettes = { dark, light }
export const usePalette = () => useAppearance(state => palettes[state.mode])

// Build each stylesheet once. Changing appearance updates mounted views
// without recreating the navigation stack, input state or network session.
export function themedStyles<T>(createStyles: (colors: typeof dark) => T) {
  const styles = { light: createStyles(light), dark: createStyles(dark) }
  return function useStyles() {
    const colors = usePalette()
    return { s: styles[colors.mode], colors }
  }
}

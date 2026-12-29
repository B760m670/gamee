import { useRef, useState } from 'react'
import { Alert, Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { CameraView, useCameraPermissions } from 'expo-camera'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

export function NodeScanner({ onScan }: { onScan: (address: string) => void }) {
  const [permission, request] = useCameraPermissions()
  const [open, setOpen] = useState(false)
  const active = useRef(false)
  const insets = useSafeAreaInsets()

  async function start() {
    try {
      if (!permission?.granted && !(await request()).granted) {
        Alert.alert('Нет доступа к камере', 'Разрешите доступ в настройках телефона или вставьте адрес вручную.')
        return
      }
      active.current = true
      setOpen(true)
    } catch {
      Alert.alert('Не удалось открыть камеру', 'Вставьте адрес вручную.')
    }
  }
  function close() {
    active.current = false
    setOpen(false)
  }

  return <>
    <Pressable accessibilityRole="button" onPress={start}>
      <Text style={styles.action}>Сканировать QR-код узла</Text>
    </Pressable>
    {open && <Modal backdropColor="#000000" visible onRequestClose={close} animationType="slide">
      <View style={styles.wrap}>
        <CameraView style={StyleSheet.absoluteFill} facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onMountError={() => {
            close()
            Alert.alert('Камера недоступна', 'Вставьте адрес вручную.')
          }}
          onBarcodeScanned={({ data }) => {
            if (!active.current) return
            close()
            onScan(data)
          }} />
        <View style={[styles.bar, { paddingTop: insets.top + 12 }]}>
          <Text style={styles.title}>QR-код узла SpiritChat или Spirit Node</Text>
          <Pressable accessibilityRole="button" onPress={close}>
            <Text style={styles.action}>Отмена</Text>
          </Pressable>
        </View>
      </View>
    </Modal>}
  </>
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: '#000' },
  bar: { backgroundColor: 'rgba(0,0,0,0.76)', padding: 18, gap: 8 },
  title: { fontSize: 18, fontWeight: '600', color: '#fff' },
  action: { color: '#60a5fa', fontSize: 16, paddingVertical: 8 },
})

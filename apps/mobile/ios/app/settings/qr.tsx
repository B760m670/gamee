import { useRouter } from 'expo-router'
import { QrCodeModal } from '../../components/QrCodeModal'

export default function QRScreen() {
  const router = useRouter()
  return <QrCodeModal visible onClose={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/settings')} />
}

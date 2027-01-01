import { Alert } from 'react-native'

const disclosure = 'Spirit Link на Sites помогает связаться из разных сетей. Сервис видит IP, открытый ключ, время и участников соединения. По хешу можно угадать имя. Содержимое сообщений зашифровано.'

export function confirmDiscovery(enable: (link: boolean) => void) {
  Alert.alert('Обнаружение через интернет',
    'Участники сети могут узнать ваш адрес и угадать искомое имя. При автоматическом поиске узлов GitHub может видеть IP. Записи могут сохраняться после отключения.\n\n' + disclosure,
    [{ text: 'Отмена', style: 'cancel' }, { text: 'Без Spirit Link', onPress: () => enable(false) },
      { text: 'Со Spirit Link', onPress: () => enable(true) }])
}

export function confirmLink(enable: () => void) {
  Alert.alert('Включить Spirit Link?', disclosure,
    [{ text: 'Отмена', style: 'cancel' }, { text: 'Включить', onPress: enable }])
}

import { usePalette } from '../../store/appearance'
import { Stack } from 'expo-router'

export default function OnboardingLayout() {
  const colors = usePalette()
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.background },
        gestureEnabled: false,
      }}
    />
  )
}

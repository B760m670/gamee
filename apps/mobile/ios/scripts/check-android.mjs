import { readFileSync } from 'node:fs'
import { deepStrictEqual, ok } from 'node:assert'

const base = new URL('../modules/spiritchat-crypto-core/', import.meta.url)
const read = file => readFileSync(new URL(file, base), 'utf8')
const kotlin = read('android/src/main/java/expo/modules/spiritchatcryptocore/SpiritchatCryptoCoreModule.kt')
const methods = text => [...text.matchAll(/(?:Async)?Function\("([A-Za-z0-9]+)"/g)].map(m => m[1]).sort()
const swift = methods(read('ios/SpiritchatCryptoCoreModule.swift'))
ok(swift.length >= 64)
deepStrictEqual(methods(kotlin), swift)
ok(!kotlin.includes('notPortedYet'))
console.log('Android implements the same', swift.length, 'method names as Swift')

// Expo Router calls isLiquidGlassAvailable immediately on module load.
const project = new URL('../', import.meta.url)
const metro = readFileSync(new URL('metro.config.js', project), 'utf8')
ok(!metro.includes('expo-glass-effect'), 'Keep Expo Router feature detection on the real package')

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = ts.transpileModule(readFileSync(new URL('../store/appearance.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText

function mount(storage) {
  const alerts = []
  const modules = {
    zustand: { create: init => {
      const state = init()
      return Object.assign(select => select(state), { getState: () => state, setState: s => Object.assign(state, s) })
    } },
    'react-native': { Alert: { alert: message => alerts.push(message) } },
    '@react-native-async-storage/async-storage': { default: storage },
  }
  const out = {}
  new Function('require', 'exports', source)(name => modules[name], out)
  return { ...out, alerts }
}

test('appearance defaults to dark, survives restart and serializes rapid changes', async () => {
  const values = new Map()
  const storage = { getItem: key => values.get(key), setItem: async (key, value) => {
    if (value === 'light') await new Promise(resolve => setTimeout(resolve, 8))
    values.set(key, value)
  } }
  const app = mount(storage)
  await app.restoreAppearance()
  const useStyles = app.themedStyles(c => ({ background: c.background }))
  const first = useStyles()
  assert.equal(first.colors.mode, 'dark')
  const a = app.chooseAppearance('light')
  assert.equal(useStyles().s.background, '#ffffff')
  await Promise.all([a, app.chooseAppearance('dark')])
  assert.equal(useStyles().s, first.s)
  assert.deepEqual([...values.values()], ['dark'])
  await app.chooseAppearance('light')
  const reopened = mount(storage)
  await reopened.restoreAppearance()
  assert.equal(reopened.usePalette().mode, 'light')
})

test('stale preference read, corrupt data and failed storage cannot block startup or reset a new selection', async () => {
  let finish
  const a = mount({ getItem: () => new Promise(r => { finish = r }), setItem: () => { throw Error() } })
  const restore = a.restoreAppearance()
  await a.chooseAppearance('light')
  finish('dark')
  await restore
  assert.equal(a.usePalette().mode, 'light')
  assert.equal(a.alerts.length, 1)
  for (const getItem of [() => 'invalid', () => { throw Error() }]) {
    const b = mount({ getItem })
    await b.restoreAppearance()
    assert.deepEqual(b.useAppearance.getState(), { ready: true, mode: 'dark' })
  }
})

test('body text, errors, actions and bubble text have accessible contrast in both palettes', () => {
  function luminance(hex) {
    const channels = hex.slice(1).match(/../g).map(c => parseInt(c, 16) / 255)
      .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
  }
  for (const c of Object.values(mount({}).palettes)) {
    const pairs = [['text', 'background'], ['text', 'card'], ['secondary', 'panel'], ['danger', 'errorPanel'],
      ['accent', 'background'], ['onAccent', 'bubble'], ['onAccent', 'primary'], ['text', 'field']]
    for (const [fg, bg] of pairs) {
      const [dark, light] = [luminance(c[fg]), luminance(c[bg])].sort((a, b) => a - b)
      assert.ok((light + 0.05) / (dark + 0.05) >= 4.5, [c.mode, fg, bg].join('/'))
    }
  }
})

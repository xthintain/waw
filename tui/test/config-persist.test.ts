/**
 * Frame C's outcome, end to end: what the picker adds is what `s` writes.
 *
 * The picker and the save are two halves of one promise — "bring in a provider" — and
 * the failure mode is quiet: a pick that joins the draft but never reaches the file looks
 * exactly like a pick that worked, until the next boot. So this drives the panel's own
 * keys (add → save) and then reads the file the way the next boot would.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { panelKey } from '../src/config/panel-keys.js'
import { actable, openPanel } from '../src/config/panel-state.js'
import { readProviders } from '../src/config/provider-choices.js'
import { saveConfig } from '../src/config/index.js'
import type { PanelContext } from '../src/config/panel-state.js'

const ctx = (): PanelContext => ({
  shell: 'pwsh',
  shellFromEnv: false,
  apiKeyFromEnv: false,
  leading: '1.5',
  autoCompact: 'on',
  threshold: '85%',
})

/** A config dir with a catalogue, as the panel's own shape writes it. */
function configDir(providers: Record<string, unknown>[]): string {
  const root = join(process.cwd(), 'node_modules', '.waw-config-test')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'cfg-'))
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({ llm: { active: providers[0]?.id ?? '', providers }, keepMe: { x: 1 } }),
  )
  return dir
}

const open = (providers: Record<string, unknown>[]) =>
  openPanel({ active: providers[0]?.id, providers }, ctx())

const press = (s: ReturnType<typeof open>, key: Parameters<typeof panelKey>[1]) =>
  panelKey(s, key).state

/** Save the draft the way the App's effect does, then read the file back. */
function saveDraft(dir: string, s: ReturnType<typeof open>) {
  saveConfig(dir, { llm: { active: s.draft.active, providers: s.draft.providers } })
  return readProviders(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).llm)
}

const base = [
  { id: 'local', label: 'local', baseUrl: 'http://127.0.0.1:8000/v1', wireFormat: 'openai_chat' },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    wireFormat: 'openai_chat',
  },
]

describe('what the picker adds is what the file gets', () => {
  it('writes a provider typed on the picker line', () => {
    const dir = configDir(base)
    let s = press(open(base), { input: 'a' })
    for (const ch of 'mine https://mine.test/v1 anthropic_messages') s = press(s, { input: ch })
    s = press(s, { return: true })
    expect(s.draft.providers.map((p) => p.id)).toContain('mine')

    const written = saveDraft(dir, s)
    expect(written.providers.map((p) => p.id)).toEqual(['local', 'deepseek', 'mine'])
    // And the entry kept what the line said, not just its id.
    expect(written.providers.find((p) => p.id === 'mine')).toMatchObject({
      baseUrl: 'https://mine.test/v1',
      wireFormat: 'anthropic_messages',
    })
  })

  it('writes a provider picked from the presets', () => {
    const dir = configDir(base)
    // The first preset on an empty query — whatever llm-compat ships.
    let s = press(open(base), { input: 'a' })
    s = press(s, { return: true })
    expect(s.draft.providers).toHaveLength(3)
    const written = saveDraft(dir, s)
    expect(written.providers).toHaveLength(3)
    expect(written.active).toBe('local') // adding is not switching
  })

  it('writes a REMOVAL, not just the surviving rows on screen', () => {
    // The quiet failure this exists for: a removed row that comes back on the next boot.
    const dir = configDir(base)
    const s = open(base)
    const idx = actable(s).findIndex((r) => r.kind === 'provider' && r.id === 'deepseek')
    const after = press({ ...s, cursor: idx }, { input: 'x' })
    expect(after.draft.providers.map((p) => p.id)).toEqual(['local'])
    expect(saveDraft(dir, after).providers.map((p) => p.id)).toEqual(['local'])
  })

  it('a SWITCH lands in `active`, and the catalogue stays whole', () => {
    const dir = configDir(base)
    const s = open(base)
    const idx = actable(s).findIndex((r) => r.kind === 'provider' && r.id === 'deepseek')
    const after = press({ ...s, cursor: idx }, { return: true })
    const written = saveDraft(dir, after)
    expect(written.active).toBe('deepseek')
    expect(written.providers.map((p) => p.id)).toEqual(['local', 'deepseek'])
  })

  it('leaves a key it does not understand alone', () => {
    // The file is the user's: writing the catalogue must not cost them `keepMe`.
    const dir = configDir(base)
    saveDraft(dir, open(base))
    const whole = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'))
    expect(whole.keepMe).toEqual({ x: 1 })
  })
})

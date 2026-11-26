/**
 * Frames A, B and D as a contract.
 *
 * The panel's whole job is to answer two questions fast — where is the thing I came
 * for, and WHEN will the change be true — so the tests below are about those, not about
 * pixels: one cursor over both sections, a switch that is a DRAFT (so `esc` can abandon
 * it), a provider that only takes effect on the next run, and refusals that say why.
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_SHELLS } from '../src/agent/shell-target.js'
import { panelKey, nextSettingValue } from '../src/config/panel-keys.js'
import { actable, openPanel, rows } from '../src/config/panel-state.js'
import type { PanelContext } from '../src/config/panel-state.js'

const ctx = (over: Partial<PanelContext> = {}): PanelContext => ({
  shell: 'pwsh',
  shellFromEnv: true,
  apiKeyFromEnv: false,
  leading: '1.5',
  autoCompact: 'on',
  threshold: '85%',
  ...over,
})

const llm = () => ({
  active: 'vllm',
  providers: [
    {
      id: 'vllm',
      label: 'vLLM (local)',
      baseUrl: 'http://127.0.0.1:8000/v1',
      wireFormat: 'openai_chat',
      apiKey: 'EMPTY',
    },
    {
      id: 'deepseek',
      label: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      wireFormat: 'openai_chat',
    },
    {
      id: 'anthropic',
      label: 'Anthropic',
      baseUrl: 'https://api.anthropic.com',
      wireFormat: 'anthropic_messages',
    },
  ],
})

const open = (over: Partial<PanelContext> = {}) => openPanel(llm(), ctx(over))

/** Press a key and keep only the state (the effects are asserted where they matter). */
const press = (s: ReturnType<typeof open>, key: Parameters<typeof panelKey>[1]) =>
  panelKey(s, key).state

const down = { downArrow: true }
const enter = { return: true }
const esc = { escape: true }
const letter = (c: string) => ({ input: c })

describe('the cursor walks settings and providers as ONE list', () => {
  it('draws a heading for the provider section but never lands on it', () => {
    const s = open()
    expect(rows(s).some((r) => r.kind === 'section')).toBe(true)
    expect(actable(s).every((r) => r.kind !== 'section')).toBe(true)
  })

  it('reaches the providers by pressing down past the settings', () => {
    // A cursor per section would stop at the heading; this is the regression the
    // plugin registry already had to fix.
    let s = open()
    const settings = actable(s).filter((r) => r.kind === 'setting').length
    for (let i = 0; i < settings; i++) s = press(s, down)
    expect(actable(s)[s.cursor]?.kind).toBe('provider')
  })

  it('stops at the last row instead of running past it', () => {
    let s = { ...open(), cursor: 99 }
    s = press(s, down)
    expect(s.cursor).toBe(actable(s).length - 1)
  })
})

describe('switching a provider is a draft, not a write', () => {
  it('moves ● to the row under the cursor and says when it lands', () => {
    const s = {
      ...open(),
      cursor: actable(open()).findIndex((r) => r.kind === 'provider' && r.id === 'deepseek'),
    }
    const res = panelKey(s, enter)
    expect(res.state.draft.active).toBe('deepseek')
    expect(res.state.notice).toMatch(/next turn/)
    // The effect is the OTHER half: the panel records, the App performs.
    expect(res.effect).toEqual({ kind: 'apply', active: 'deepseek' })
  })

  it('keeps the outgoing provider in the list, marked as the one it was', () => {
    let s = {
      ...open(),
      cursor: actable(open()).findIndex((r) => r.kind === 'provider' && r.id === 'deepseek'),
    }
    s = press(s, enter)
    const was = actable(s).find((r) => r.kind === 'provider' && r.was)
    expect(was && was.kind === 'provider' ? was.id : null).toBe('vllm')
  })

  it('does not touch `live` — so esc can abandon the switch', () => {
    let s = {
      ...open(),
      cursor: actable(open()).findIndex((r) => r.kind === 'provider' && r.id === 'deepseek'),
    }
    s = press(s, enter)
    expect(s.live.active).toBe('vllm')
    expect(s.draft.active).toBe('deepseek')
  })

  it('does nothing when the row is already in force', () => {
    const s = {
      ...open(),
      cursor: actable(open()).findIndex((r) => r.kind === 'provider' && r.id === 'vllm'),
    }
    expect(panelKey(s, enter).effect).toBeUndefined()
  })
})

describe('the panel refuses what it cannot do, and says why', () => {
  it('will not remove the provider in force', () => {
    // `x` must never be the key that changes which provider runs: switching away is
    // the deliberate act.
    const s = {
      ...open(),
      cursor: actable(open()).findIndex((r) => r.kind === 'provider' && r.active),
    }
    const after = press(s, letter('x'))
    expect(after.draft.providers).toHaveLength(3)
    expect(after.notice).toMatch(/switch away first/)
  })

  it('removes a parked provider', () => {
    const s = {
      ...open(),
      cursor: actable(open()).findIndex((r) => r.kind === 'provider' && r.id === 'anthropic'),
    }
    const after = press(s, letter('x'))
    expect(after.draft.providers.map((p) => p.id)).toEqual(['vllm', 'deepseek'])
  })

  it('will not remove the last provider — the session always has one', () => {
    const one = openPanel(
      {
        active: 'only',
        providers: [{ id: 'only', baseUrl: 'https://a/v1', wireFormat: 'openai_chat' }],
      },
      ctx(),
    )
    // It is in force, so `x` refuses for THAT reason first — which is the right refusal.
    const s = { ...one, cursor: actable(one).findIndex((r) => r.kind === 'provider') }
    expect(press(s, letter('x')).notice).toMatch(/switch away first|last provider/)
  })

  it('keeps the cursor on a real row after a removal', () => {
    // Removing the last row while the cursor is on it would leave the cursor pointing
    // at nothing, and every key would then refuse silently.
    const base = open()
    const idx = actable(base).findIndex((r) => r.kind === 'provider' && r.id === 'anthropic')
    const after = press({ ...base, cursor: idx }, letter('x'))
    expect(actable(after)[after.cursor]).toBeDefined()
  })

  it('says there is nothing to save rather than writing quietly', () => {
    expect(press(open(), letter('s')).notice).toMatch(/nothing to save/)
  })
})

describe('settings cycle, and report which of them land when', () => {
  it('cycles each setting to a sane next value', () => {
    expect(nextSettingValue('leading', '1.5')).toBe('2')
    expect(nextSettingValue('autoCompact', 'on')).toBe('off')
    expect(nextSettingValue('threshold', '85%')).toBe('90%')
  })

  // The shell cycle is per-platform: offering `cmd` on Linux (or `zsh` on Windows)
  // would name a shell the machine cannot spawn, and picking it would leave the tool
  // unable to run anything.
  it('cycles the shell through ONLY shells this platform has', () => {
    const win = ['pwsh', 'powershell', 'cmd', 'bash']
    expect(nextSettingValue('shell', 'pwsh', win)).toBe('powershell')
    expect(nextSettingValue('shell', 'powershell', win)).toBe('cmd')
    expect(nextSettingValue('shell', 'cmd', win)).toBe('bash')
    expect(nextSettingValue('shell', 'bash', win)).toBe('pwsh') // wraps

    const posix = ['sh', 'bash', 'zsh']
    expect(nextSettingValue('shell', 'sh', posix)).toBe('bash')
    expect(nextSettingValue('shell', 'bash', posix)).toBe('zsh')
    expect(nextSettingValue('shell', 'zsh', posix)).toBe('sh') // wraps
    expect(nextSettingValue('shell', 'zsh', posix)).not.toBe('cmd')
  })

  it('does not jump from the resolved PowerShell 5.1 to a pwsh this machine lacks', () => {
    // When pwsh 7 is absent the feed reports `powershell`; it used to be absent
    // from the Windows cycle, so the panel treated it as unknown and returned the
    // first entry — `pwsh`, the shell the resolver had just found missing. The
    // resulting WAW_SHELL_EXECUTABLE was then ENOENT for every command.
    if (process.platform !== 'win32') return
    expect(DEFAULT_SHELLS).toContain('powershell')
    expect(nextSettingValue('shell', 'powershell')).not.toBe('pwsh')
  })

  it('offers the platform default cycle when the panel does not say otherwise', () => {
    // DEFAULT_SHELLS is per-platform, so the bare call has to be a member of it.
    const next = nextSettingValue('shell', 'nonsense')
    expect(next).toBeTruthy()
    expect(next).not.toBe('nonsense')
  })

  it('tells the feed about the setting it changed', () => {
    const s = { ...open(), cursor: 0 } // the shell row
    const res = panelKey(s, enter)
    // Whatever the panel cycles to, the effect must name the same value it stored —
    // a panel whose row and effect disagree changes something other than what it drew.
    expect(res.effect?.kind).toBe('setting')
    expect((res.effect as { id: string }).id).toBe('shell')
    expect((res.effect as { value: string }).value).toBe(res.state.settings[0]?.value)
  })

  it('drops the env marker once the user has chosen a value', () => {
    // `env` means "the environment decided this"; after a change the environment did
    // not, and leaving the mark would claim otherwise.
    const s = { ...open(), cursor: 0 }
    expect(s.settings[0]?.from).toBe('env')
    expect(press(s, enter).settings[0]?.from).toBeUndefined()
  })
})

describe('frame D — saving settles the account', () => {
  it('saves the draft and marks it live', () => {
    let s = {
      ...open(),
      cursor: actable(open()).findIndex((r) => r.kind === 'provider' && r.id === 'deepseek'),
    }
    s = press(s, enter)
    const res = panelKey(s, letter('s'))
    expect(res.effect).toEqual({ kind: 'save' })
    expect(res.state.live.active).toBe('deepseek')
    expect(res.state.notice).toMatch(/saved/)
  })

  it('esc closes the panel', () => {
    expect(panelKey(open(), esc).effect).toEqual({ kind: 'close' })
  })
})

describe('the api key row has an identity of its own', () => {
  const idx = (id: string) =>
    actable(open({ theme: 'auto' })).findIndex((r) => r.kind === 'setting' && r.setting.id === id)

  it('cycling the palette never rewrites the api key row', () => {
    // Both rows were once `id: 'theme'`, so the cycle wrote the palette's value
    // into the key row too — the panel then reported the key as `dark`.
    let s = { ...open({ theme: 'auto' }), cursor: idx('theme') }
    s = press(s, enter)
    const theme = s.settings.find((x) => x.id === 'theme')!.value
    const key = s.settings.find((x) => x.id === 'apiKey')!.value
    expect(theme).not.toBe('auto')
    expect(key).toBe('•••••• set')
  })

  it('enter on it says where a key comes from instead of doing nothing', () => {
    const s = { ...open({ theme: 'auto' }), cursor: idx('apiKey') }
    const res = press(s, enter)
    expect(res.notice).toMatch(/api key/)
    expect(res.notice).toMatch(/\ba\b/)
  })
})

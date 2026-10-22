/**
 * Frame C — adding a provider — as a contract.
 *
 * The picker is one screen over two sources (presets, and a typed line), and the
 * thing worth pinning is not the layout: it is that a pick or a line produces a
 * valid `ProviderEntry` and that a bad line is REFUSED with the rule it broke. A
 * provider with a wrong wire format answers nothing, which is much harder to
 * diagnose than a rejected keystroke.
 */
import { describe, expect, it } from 'vitest'
import {
  activeProvider,
  entryFromChoice,
  filterProviders,
  hostOf,
  parseProviderLine,
  providerChoices,
  readProviders,
  writeProviders,
} from '../src/config/provider-choices.js'
import type { LlmProviderPreset } from '@waw/llm-compat'

const preset = (over: Partial<LlmProviderPreset> = {}): LlmProviderPreset => ({
  id: 'deepseek',
  name: 'DeepSeek',
  websiteUrl: 'https://platform.deepseek.com',
  baseUrl: 'https://api.deepseek.com/v1',
  defaultModel: 'deepseek-chat',
  wireFormat: 'openai_chat',
  authStrategy: 'bearer',
  ...over,
})

describe('the presets the picker offers', () => {
  it('draws the host, not the whole URL, in the middle column', () => {
    expect(hostOf('https://api.deepseek.com/v1')).toBe('api.deepseek.com')
    expect(hostOf('http://192.168.90.62:8000/v1')).toBe('192.168.90.62:8000')
  })

  it('shows a hand-written non-URL as written rather than mangling it', () => {
    // The panel is where a typo gets corrected; hiding it would hide the mistake.
    expect(hostOf('my-gateway.local/v1')).toBe('my-gateway.local')
  })

  it('reduces a preset to the four things a pick has to fill', () => {
    const [c] = providerChoices([preset()])
    expect(c).toEqual({
      id: 'deepseek',
      label: 'DeepSeek',
      host: 'api.deepseek.com',
      wireFormat: 'openai_chat',
      model: 'deepseek-chat',
    })
  })

  it('marks a self-hosted preset as needing a URL', () => {
    const [c] = providerChoices([preset({ requiresBaseUrl: true })])
    expect(c!.needsBaseUrl).toBe(true)
  })

  it('offers the real llm-compat list by default', () => {
    // Not a fixture check: the panel must actually have presets to show.
    const choices = providerChoices()
    expect(choices.length).toBeGreaterThan(3)
    expect(choices.every((c) => c.id && c.host && c.wireFormat)).toBe(true)
  })
})

describe('filtering', () => {
  const choices = providerChoices([
    preset(),
    preset({ id: 'vllm', name: 'vLLM (local)', baseUrl: 'http://127.0.0.1:8000/v1' }),
    preset({
      id: 'anthropic',
      name: 'Anthropic',
      baseUrl: 'https://api.anthropic.com',
      wireFormat: 'anthropic_messages',
    }),
  ])

  it('matches id, label, host or model — one habit with the palette', () => {
    expect(filterProviders(choices, 'anth').map((c) => c.id)).toEqual(['anthropic'])
    expect(filterProviders(choices, '127.0.0.1').map((c) => c.id)).toEqual(['vllm'])
    // vLLM's preset also defaults to deepseek-chat, so this matches both — the
    // SEARCH is right; a test that demanded one row would be demanding the fiction.
    expect(
      filterProviders(choices, 'deepseek-chat')
        .map((c) => c.id)
        .sort(),
    ).toEqual(['anthropic', 'deepseek', 'vllm'])
  })

  it('returns everything for an empty query', () => {
    expect(filterProviders(choices, '  ')).toHaveLength(3)
  })

  it('returns nothing rather than erroring when nothing matches', () => {
    // The screen says "no matches"; it does not throw on an empty list.
    expect(filterProviders(choices, 'nope')).toEqual([])
  })
})

describe('a pick becomes an entry', () => {
  it('fills endpoint, wire format and model from the preset', () => {
    const [c] = providerChoices([preset()])
    expect(entryFromChoice(c!)).toEqual({
      id: 'deepseek',
      label: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      wireFormat: 'openai_chat',
      model: 'deepseek-chat',
    })
  })

  it('takes a typed base URL when the preset is self-hosted', () => {
    const [c] = providerChoices([preset({ requiresBaseUrl: true })])
    expect(entryFromChoice(c!, 'http://192.168.1.5:8000/v1').baseUrl).toBe(
      'http://192.168.1.5:8000/v1',
    )
  })

  it('never carries an API key — a preset has none to leak', () => {
    const [c] = providerChoices([preset()])
    expect(entryFromChoice(c!).apiKey).toBeUndefined()
  })
})

describe('the one-line grammar', () => {
  it('reads id + endpoint', () => {
    const r = parseProviderLine('local http://127.0.0.1:8000/v1')
    expect(r).toMatchObject({
      ok: true,
      entry: { id: 'local', label: 'local', baseUrl: 'http://127.0.0.1:8000/v1' },
    })
  })

  it('defaults the wire format to openai_chat', () => {
    const r = parseProviderLine('local http://127.0.0.1:8000/v1')
    expect(r.ok && r.entry.wireFormat).toBe('openai_chat')
  })

  it('reads an api key and a wire format in either order', () => {
    // People write them either way; refusing one order would be pedantry.
    expect(parseProviderLine('a https://h/v1 sk-1 anthropic_messages')).toMatchObject({
      ok: true,
      entry: { apiKey: 'sk-1', wireFormat: 'anthropic_messages' },
    })
    expect(parseProviderLine('a https://h/v1 anthropic_messages sk-1')).toMatchObject({
      ok: true,
      entry: { apiKey: 'sk-1', wireFormat: 'anthropic_messages' },
    })
  })

  it('refuses an endpoint that is not one, and says why', () => {
    const r = parseProviderLine('local 127.0.0.1:8000')
    expect(r.ok).toBe(false)
    expect(r.ok === false ? r.error : '').toMatch(/http/)
  })

  it('refuses an unknown wire format rather than defaulting it', () => {
    // A wrong wire format yields a session that answers NOTHING — far worse to
    // diagnose than a rejected line.
    const r = parseProviderLine('a https://h/v1 openai_legacy')
    expect(r.ok).toBe(false)
    expect(r.ok === false ? r.error : '').toMatch(/unknown wire format/)
  })

  it('shows the shape for an empty line', () => {
    expect(parseProviderLine('   ')).toMatchObject({ ok: false, error: /id endpoint/ })
  })

  it('refuses a third free token instead of guessing which is which', () => {
    const r = parseProviderLine('a https://h/v1 sk-1 openai_chat extra')
    expect(r.ok).toBe(false)
    expect(r.ok === false ? r.error : '').toMatch(/unexpected "extra"/)
  })
})

describe('the file holds several providers, and old files keep working', () => {
  it('reads the list form as written', () => {
    const list = readProviders({
      active: 'b',
      providers: [
        { id: 'a', baseUrl: 'https://a/v1', wireFormat: 'openai_chat' },
        { id: 'b', baseUrl: 'https://b/v1', wireFormat: 'anthropic_messages' },
      ],
    })
    expect(list.active).toBe('b')
    expect(list.providers.map((p) => p.id)).toEqual(['a', 'b'])
  })

  it('reads TODAY’s flat block as one provider — an upgrade must not break a config', () => {
    // The file is the user's: invalidating it on upgrade is not an upgrade.
    const list = readProviders({
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-x',
      model: 'deepseek-chat',
      wireFormat: 'openai_chat',
    })
    expect(list.providers).toHaveLength(1)
    expect(list.providers[0]).toMatchObject({
      id: 'default',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-x',
      wireFormat: 'openai_chat',
      model: 'deepseek-chat',
    })
  })

  it('falls back to the first entry when `active` names nothing', () => {
    // A hand-edited file with a stale pointer must still start a session.
    const list = readProviders({
      active: 'gone',
      providers: [{ id: 'a', baseUrl: 'https://a/v1', wireFormat: 'openai_chat' }],
    })
    expect(list.active).toBe('a')
    expect(activeProvider(list)?.id).toBe('a')
  })

  it('drops an entry that could never start, and keeps the rest', () => {
    // No baseUrl means a provider that cannot be reached; one bad entry must not
    // cost the others.
    const list = readProviders({
      active: 'ok',
      providers: [
        { id: 'broken', wireFormat: 'openai_chat' },
        { id: 'ok', baseUrl: 'https://ok/v1', wireFormat: 'openai_chat' },
      ],
    })
    expect(list.providers.map((p) => p.id)).toEqual(['ok'])
  })

  it('writes the list form, never a flat copy that could disagree', () => {
    const written = writeProviders({
      active: 'b',
      providers: [
        { id: 'a', baseUrl: 'https://a/v1', wireFormat: 'openai_chat' },
        { id: 'b', baseUrl: 'https://b/v1', wireFormat: 'anthropic_messages' },
      ],
    })
    expect(written.active).toBe('b')
    expect(written.providers).toHaveLength(2)
    // No flat fields: two representations of the same provider could drift apart.
    expect(Object.keys(written).sort()).toEqual(['active', 'providers'])
  })
})

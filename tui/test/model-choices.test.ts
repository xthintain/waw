/**
 * `/model` — the list a user sees, and the two ways it can be wrong.
 *
 * The bundle is `/config` + `/model`: one chooses the provider, the other the model of
 * it. What this pins is that `/model` opens INSTANTLY (no network round trip before the
 * first frame) and that a provider the endpoint has never heard of does not turn into an
 * empty screen.
 */
import { describe, expect, it } from 'vitest'
import {
  filterModels,
  knownModels,
  mergeFetched,
  modelsEndpoint,
} from '../src/config/model-choices.js'
import { providerChoices } from '../src/config/provider-choices.js'
import {
  modelPanelKey,
  modelRows,
  modelsFetched,
  openModelPanel,
} from '../src/config/model-panel.js'
import type { ProviderEntry } from '../src/config/provider-choices.js'

const provider = (over: Partial<ProviderEntry> = {}): ProviderEntry => ({
  id: 'deepseek',
  label: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com/v1',
  wireFormat: 'openai_chat',
  model: 'deepseek-chat',
  ...over,
})

describe('the list opens with what is already known', () => {
  it('offers the model in force first', () => {
    // The model the session is using is the one the user expects to see at the top.
    const models = knownModels(provider(), providerChoices())
    expect(models[0]).toEqual({ id: 'deepseek-chat', source: 'in force' })
  })

  it('adds the preset default for this provider — without a network call', () => {
    // A provider whose entry carries no model still gets a starting point.
    const models = knownModels(provider({ model: undefined }), providerChoices())
    expect(models.map((m) => m.id)).toContain('deepseek-chat')
    expect(models[0]?.source).toBe('preset')
  })

  it('does not offer the same model twice', () => {
    // 'in force' and 'preset' usually agree; two identical rows would look like a bug.
    const models = knownModels(provider(), providerChoices())
    expect(new Set(models.map((m) => m.id)).size).toBe(models.length)
  })

  it('survives a provider no preset knows', () => {
    // A hand-typed provider is normal; it must still show the model it is using.
    const models = knownModels(provider({ id: 'mine', model: 'my-model' }), providerChoices())
    expect(models).toEqual([{ id: 'my-model', source: 'in force' }])
  })

  it('shows nothing rather than a blank row when there is no model anywhere', () => {
    const models = knownModels(provider({ id: 'mine', model: undefined }), providerChoices())
    expect(models).toEqual([])
  })
})

describe('what the endpoint adds', () => {
  it('appends fetched models after the known ones, marked as coming from the endpoint', () => {
    const known = knownModels(provider(), providerChoices())
    const merged = mergeFetched(known, ['deepseek-reasoner', 'deepseek-chat'])
    expect(merged.map((m) => m.id)).toEqual(['deepseek-chat', 'deepseek-reasoner'])
    expect(merged[1]?.source).toBe('endpoint')
    // The known row keeps ITS source: the endpoint did not discover it.
    expect(merged[0]?.source).toBe('in force')
  })

  it('never loses the list it had when the fetch brings nothing', () => {
    // "The endpoint is down" and "this provider offers nothing" are different facts, and
    // an empty screen cannot tell them apart.
    const known = knownModels(provider(), providerChoices())
    expect(mergeFetched(known, [])).toEqual(known)
  })

  it('hits the URL llm-compat computes for this wire format', () => {
    expect(modelsEndpoint(provider())).toBe('https://api.deepseek.com/v1/models')
    expect(modelsEndpoint(provider({ baseUrl: 'https://api.anthropic.com' }))).toBe(
      'https://api.anthropic.com/v1/models',
    )
  })
})

describe('filtering', () => {
  const models = mergeFetched(knownModels(provider(), providerChoices()), ['deepseek-reasoner'])

  it('matches by substring, the rule the palette and the picker share', () => {
    expect(filterModels(models, 'reason').map((m) => m.id)).toEqual(['deepseek-reasoner'])
  })

  it('returns everything for an empty query', () => {
    expect(filterModels(models, '  ')).toHaveLength(models.length)
  })

  it('returns nothing rather than throwing when nothing matches', () => {
    expect(filterModels(models, 'zzz')).toEqual([])
  })
})

const s0 = () => openModelPanel(provider())

describe('the /model panel', () => {
  it('opens with the known list and says it is still loading', () => {
    // It must NOT wait for the network: a picker that blocks on a round trip is one
    // people stop opening.
    const s = s0()
    expect(s.models[0]).toMatchObject({ id: 'deepseek-chat' })
    expect(s.loading).toBe(true)
  })

  it('extends the list when the endpoint answers', () => {
    const s = modelsFetched(s0(), { ok: true, models: ['deepseek-reasoner'] })
    expect(s.models.map((m) => m.id)).toEqual(['deepseek-chat', 'deepseek-reasoner'])
    expect(s.loading).toBe(false)
    expect(s.notice).toBeNull()
  })

  it('keeps the known list and says why when the endpoint fails', () => {
    // The distinction the whole design hangs on: unreachable is not empty.
    const s = modelsFetched(s0(), { ok: false, models: [], reason: 'connection refused' })
    expect(s.models.map((m) => m.id)).toEqual(['deepseek-chat'])
    expect(s.notice).toMatch(/connection refused/)
  })

  it('re-clamps the cursor when the endpoint knows fewer models than the preset', () => {
    let s = modelsFetched(s0(), { ok: true, models: ['a', 'b', 'c'] })
    s = modelPanelKey({ ...s, cursor: 3 }, { downArrow: true }).state
    expect(s.cursor).toBe(3)
    s = modelsFetched(
      { ...s, models: [{ id: 'only', source: 'in force' }] },
      { ok: true, models: [] },
    )
    expect(modelRows(s).length).toBe(1)
    expect(s.cursor).toBe(0)
  })

  it('picks the row under the cursor, and records the effect rather than applying it', () => {
    const s = modelsFetched(s0(), { ok: true, models: ['deepseek-reasoner'] })
    const res = modelPanelKey({ ...s, cursor: 1 }, { return: true })
    expect(res.effect).toEqual({ kind: 'pick', model: 'deepseek-reasoner' })
    expect(res.state.picked).toBe('deepseek-reasoner')
    expect(res.state.notice).toMatch(/next turn/)
  })

  it('does nothing when the row is already in force', () => {
    expect(modelPanelKey(s0(), { return: true }).effect).toBeUndefined()
  })

  it('takes the filter as a model name when it matches nothing', () => {
    // This replaced the old "no model to pick — clear the filter" refusal. Filtering to
    // nothing no longer means "you asked for something impossible": it means you TYPED a
    // model, and enter takes it. The keyboard gesture stays the same, the meaning of a
    // miss flips from a dead end into the feature.
    const s = modelPanelKey(s0(), { input: 'z' }).state
    expect(modelRows(s)).toEqual([])
    const res = modelPanelKey(s, { return: true })
    expect(res.effect).toEqual({ kind: 'pick', model: 'z' })
  })

  it('typing filters the list and puts the cursor back at the top', () => {
    // The list under the cursor just changed; the old index would select whatever
    // happens to sit there now. Keys arrive ONE CHARACTER at a time — that is how the
    // routing delivers them, so the test types them that way rather than in one string.
    let s = modelsFetched(s0(), { ok: true, models: ['deepseek-reasoner', 'deepseek-coder'] })
    for (const ch of 'reason') s = modelPanelKey({ ...s, cursor: 2 }, { input: ch }).state
    expect(modelRows(s).map((m) => m.id)).toEqual(['deepseek-reasoner'])
    expect(s.cursor).toBe(0)
  })

  it('a single letter filters by SUBSTRING, so it can match more than one row', () => {
    // 'r' is in both names — the filter is right, and a test demanding one row would be
    // demanding a fiction (the same mistake the provider picker's first test made).
    let s = modelsFetched(s0(), { ok: true, models: ['deepseek-reasoner', 'deepseek-coder'] })
    s = modelPanelKey(s, { input: 'r' }).state
    expect(modelRows(s).map((m) => m.id)).toEqual(['deepseek-reasoner', 'deepseek-coder'])
    expect(s.cursor).toBe(0)
  })

  it('esc closes', () => {
    expect(modelPanelKey(s0(), { escape: true }).effect).toEqual({ kind: 'close' })
  })
})

describe('typing a model the list does not know', () => {
  it('takes the typed line when nothing is under the cursor', () => {
    // Same rule the /config picker uses: a hit picks, a miss TYPES. The two commands are
    // a bundle, so the gesture has to be the same one.
    //
    // The query is set directly, NOT typed one character at a time through a throwaway
    // probe letter: the filter is a substring match on the whole buffer, so a probe
    // character stays in it and silently becomes part of the model name ('xmy-private-model').
    const s = { ...s0(), query: 'my-private-model' }
    expect(modelRows(s)).toEqual([])
    const res = modelPanelKey(s, { return: true })
    expect(res.effect).toEqual({ kind: 'pick', model: 'my-private-model' })
  })

  it('takes a typed line even when OTHER rows match the filter', () => {
    // The distinction that makes the key usable: the cursor is on a real row, so enter
    // picks THAT row — and the typed text is only a new model when nothing matches.
    let s = modelsFetched(s0(), { ok: true, models: ['deepseek-reasoner'] })
    for (const ch of 'reason') s = modelPanelKey(s, { input: ch }).state
    expect(modelRows(s).length).toBeGreaterThan(0)
    expect(modelPanelKey(s, { return: true }).effect).toEqual({
      kind: 'pick',
      model: 'deepseek-reasoner',
    })
  })

  it('refuses a model name that could not be one, and says the rule', () => {
    // A model name becomes an API request parameter on the next run, and the provider
    // answers that with a 404 two layers away. Cheap to refuse here, expensive to debug
    // there — the same reasoning as the endpoint check in the /config line.
    const res = modelPanelKey({ ...s0(), query: 'not a model' }, { return: true })
    expect(res.effect).toBeUndefined()
    expect(res.state.notice).toMatch(/space|valid model/i)
  })

  it('refuses a name that is only whitespace', () => {
    // A whitespace query TRIMS to empty in the filter, which restores the full list rather
    // than emptying it — so a row is under the cursor and enter takes a different path
    // entirely. The whitespace case is therefore reached with an empty list, which is what
    // a provider whose only model is already in force would give (see the test below).
    const s = { ...s0(), query: '   ', models: [] }
    expect(modelRows(s)).toEqual([])
    const res = modelPanelKey(s, { return: true })
    expect(res.effect).toBeUndefined()
    expect(res.state.notice).toMatch(/type a model name/i)
  })

  it('trims the name it takes', () => {
    // A pasted name often carries a trailing space, and the provider would 404 on it.
    const s = { ...s0(), query: 'pasted-model ' }
    const res = modelPanelKey(s, { return: true })
    expect(res.effect).toEqual({ kind: 'pick', model: 'pasted-model' })
  })
})

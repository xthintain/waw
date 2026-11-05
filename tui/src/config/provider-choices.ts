/**
 * Adding a provider, as data.
 *
 * The panel's `a` screen is one picker over two sources, and both halves are pure
 * functions here so they can be tested without a terminal:
 *
 *   · PRESETS — the `llm-compat` provider list (the cc-switch set plus this app's
 *     variants). Picking one fills id · endpoint · wire format · model at once,
 *     because those four are what a README makes you copy by hand today.
 *   · ONE LINE — the same grammar the plugin registry already uses for `a`
 *     (`id command [args…]` there, `id endpoint [key] [wire]` here), so a provider
 *     that is not in any preset is still one line away and the two surfaces teach
 *     each other.
 *
 * Nothing here writes anything: a pick or a parsed line produces a DRAFT, and the
 * panel writes `config.json` only when the user saves.
 */
import { LLM_PROVIDER_PRESETS, normalizeWireFormat, wireForModel } from '@waw/llm-compat'
import type { LlmProviderPreset, LlmWireFormat } from '@waw/llm-compat'

/** The providers a config file holds, and which one is in force. */
export interface ProviderList {
  /** The id of the entry in force. */
  active: string
  providers: ProviderEntry[]
}

/** One provider as `config.json` holds it. */
export interface ProviderEntry {
  id: string
  /** What the panel shows; defaults to the id. */
  label?: string
  baseUrl: string
  apiKey?: string
  wireFormat: LlmWireFormat
  /** The model this provider starts on. `/model` switches it later. */
  model?: string
}

/** A preset, reduced to what the picker draws and what a pick produces. */
export interface ProviderChoice {
  id: string
  label: string
  /** Host only, for the column — a full URL would eat the row. */
  host: string
  wireFormat: LlmWireFormat
  model: string
  /** Self-hosted entries need a base URL typed in; the preset only suggests one. */
  needsBaseUrl?: boolean
  isOfficial?: boolean
}

const WIRE_FORMATS: readonly LlmWireFormat[] = [
  'openai_chat',
  'openai_responses',
  'anthropic_messages',
] as const

/** `https://api.deepseek.com/v1` → `api.deepseek.com` — the picker's middle column. */
export function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host
  } catch {
    // A hand-written value that is not a URL is shown as written rather than
    // mangled: the panel is where it gets corrected.
    return baseUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  }
}

/** The presets the picker offers, newest ships first, official entries kept labelled. */
export function providerChoices(
  presets: readonly LlmProviderPreset[] = LLM_PROVIDER_PRESETS,
): ProviderChoice[] {
  return presets.map((p) => ({
    id: p.id,
    label: p.name,
    host: hostOf(p.baseUrl),
    wireFormat: p.wireFormat,
    model: p.defaultModel,
    ...(p.requiresBaseUrl ? { needsBaseUrl: true } : {}),
    ...(p.isOfficial ? { isOfficial: true } : {}),
  }))
}

/**
 * Filter by id, label, host or model — the same substring rule the command palette
 * and the file index use, so one habit covers all three.
 */
export function filterProviders(
  choices: readonly ProviderChoice[],
  query: string,
): ProviderChoice[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...choices]
  return choices.filter((c) =>
    [c.id, c.label, c.host, c.model].some((f) => f.toLowerCase().includes(q)),
  )
}

/** A pick becomes an entry. The API key is never in a preset — the user types it. */
export function entryFromChoice(choice: ProviderChoice, baseUrl?: string): ProviderEntry {
  return {
    id: choice.id,
    label: choice.label,
    baseUrl: baseUrl ?? `https://${choice.host}`,
    wireFormat: choice.wireFormat,
    model: choice.model,
  }
}

/**
 * Read the providers out of an `llm` block, whichever shape it is in.
 *
 * The list form is read as written. The FLAT form (today's file) reads as a single
 * provider with id `default` — so every config written before this existed keeps
 * working, and a user who never opens the panel never sees a difference.
 */
export function readProviders(llm: {
  active?: unknown
  providers?: unknown
  baseUrl?: unknown
  apiKey?: unknown
  model?: unknown
  wireFormat?: unknown
}): ProviderList {
  const list = Array.isArray(llm.providers) ? llm.providers : null
  if (list && list.length > 0) {
    const providers = list.filter(isProviderEntry)
    const active =
      typeof llm.active === 'string' && providers.some((p) => p.id === llm.active)
        ? llm.active
        : (providers[0]?.id ?? '')
    return { active, providers }
  }
  // Flat: one provider, named 'default' so the panel has something to show.
  return {
    active: 'default',
    providers: [
      {
        id: 'default',
        label: 'default',
        baseUrl: typeof llm.baseUrl === 'string' ? llm.baseUrl : '',
        ...(typeof llm.apiKey === 'string' ? { apiKey: llm.apiKey } : {}),
        wireFormat: (llm.wireFormat as LlmWireFormat) ?? 'openai_chat',
        ...(typeof llm.model === 'string' ? { model: llm.model } : {}),
      },
    ],
  }
}

/** The entry a run should use: the active one, falling back to the first. */
export function activeProvider(list: ProviderList): ProviderEntry | undefined {
  return list.providers.find((p) => p.id === list.active) ?? list.providers[0]
}

/**
 * The `llm` block to WRITE, given the list.
 *
 * Always the list form: once a config has been switched we keep the whole catalogue,
 * and keeping a second flat copy of the active provider would leave two sources of
 * truth that can disagree. `temperature` / `reasoningEffort` / `contextTokens` are
 * session settings, not provider ones, so they stay wherever they were.
 */
export function writeProviders(list: ProviderList): {
  active: string
  providers: ProviderEntry[]
} {
  return { active: list.active, providers: list.providers }
}

/** Fields a desktop/host push may carry. `apiKey === undefined` means "leave the key". */
export type PersistPatch = {
  model?: string
  baseUrl?: string
  apiKey?: string
  wireFormat?: string
  provider?: string
}

export type PersistResolution =
  | { ok: true; list: ProviderList; target: ProviderEntry; switched: boolean }
  | { ok: false; reason: string }

function normUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

function sameEndpoint(
  entry: { baseUrl: string; wireFormat: string },
  endpoint: { baseUrl: string; wireFormat: string },
): boolean {
  return (
    normUrl(entry.baseUrl) === normUrl(endpoint.baseUrl) && entry.wireFormat === endpoint.wireFormat
  )
}

/**
 * True when `wireForModel` would refuse to serve this model on openai_chat.
 * That is the alias rule; this file does not keep a second copy of the prefix.
 */
export function modelForcesNonChatWire(model: string | undefined | null): boolean {
  return Boolean(model?.trim()) && wireForModel(model, 'openai_chat') !== 'openai_chat'
}

/**
 * `host + '--' + wire`. A collision with a *different* endpoint gets `-2`, `-3`, …
 * The same endpoint is matched before this is called, so a repeat push does not
 * allocate another id.
 */
export function stableProviderId(
  baseUrl: string,
  wire: string,
  taken: ReadonlySet<string>,
): string {
  const host = hostOf(baseUrl) || 'provider'
  const base = `${host}--${wire}`
  if (!taken.has(base)) return base
  let n = 2
  while (taken.has(`${base}-${n}`)) n += 1
  return `${base}-${n}`
}

function overlay(
  entry: ProviderEntry,
  patch: PersistPatch,
  model: string | undefined,
): ProviderEntry {
  return {
    ...entry,
    ...(model ? { model } : {}),
    ...(patch.apiKey !== undefined ? { apiKey: patch.apiKey } : {}),
  }
}

function withTarget(
  list: ProviderList,
  target: ProviderEntry,
  previousActive: string,
): PersistResolution {
  const providers = list.providers.some((p) => p.id === target.id)
    ? list.providers.map((p) => (p.id === target.id ? target : p))
    : [...list.providers, target]
  return {
    ok: true,
    target,
    switched: previousActive !== target.id,
    list: { active: target.id, providers },
  }
}

/** Wire the patch is actually asking for, after the alias rewrite. Absent if the patch didn't say. */
function patchWire(patch: PersistPatch): LlmWireFormat | undefined {
  const model = patch.model?.trim()
  if (modelForcesNonChatWire(model)) return wireForModel(model, patch.wireFormat ?? 'openai_chat')
  if (patch.wireFormat?.trim()) return wireForModel(model, patch.wireFormat)
  return undefined
}

function resolveByEndpoint(
  list: ProviderList,
  patch: PersistPatch,
  baseUrl: string,
  wire: LlmWireFormat,
  model: string | undefined,
): PersistResolution {
  const match = list.providers.find((p) => sameEndpoint(p, { baseUrl, wireFormat: wire }))
  if (match) return withTarget(list, overlay(match, patch, model), list.active)
  const taken = new Set(list.providers.map((p) => p.id))
  const id = stableProviderId(baseUrl, wire, taken)
  const target: ProviderEntry = {
    id,
    label: id,
    baseUrl,
    wireFormat: wire,
    ...(model ? { model } : {}),
    ...(patch.apiKey !== undefined ? { apiKey: patch.apiKey } : {}),
  }
  return withTarget(list, target, list.active)
}

/**
 * Where a push lands.
 *
 * An existing row's baseUrl and wireFormat are never rewritten. The patch updates
 * model/apiKey on the row whose endpoint already matches, or creates one stable
 * row when nothing matches. A provider id the catalogue does not know is not a
 * failure when the endpoint is present — desktop ids are local UUIDs.
 */
export function resolvePersistTarget(list: ProviderList, patch: PersistPatch): PersistResolution {
  const model = patch.model?.trim() || undefined
  const wire = patchWire(patch)
  const baseUrl = patch.baseUrl?.trim() || undefined
  const named = patch.provider ? list.providers.find((p) => p.id === patch.provider) : undefined
  const endpointKnown = Boolean(baseUrl && wire)

  if (named && (!endpointKnown || sameEndpoint(named, { baseUrl: baseUrl!, wireFormat: wire! }))) {
    // A model-only (or named-id) push must not park an alias on a non-Anthropic row.
    if (
      model &&
      modelForcesNonChatWire(model) &&
      normalizeWireFormat(named.wireFormat) !== wireForModel(model, 'openai_chat')
    ) {
      return resolveByEndpoint(
        list,
        patch,
        named.baseUrl,
        wireForModel(model, named.wireFormat),
        model,
      )
    }
    return withTarget(list, overlay(named, patch, model), list.active)
  }

  if (endpointKnown) return resolveByEndpoint(list, patch, baseUrl!, wire!, model)

  // A model identifies the provider that already serves it. A model-only push
  // (the desktop's host snapshot carries no endpoint when the hub entry came
  // from `/llm`) must not park an alias on whichever row happens to be active:
  // that is how a cc-switch alias ended up on the magpie endpoint and made every
  // run 404. The row that already holds the model wins.
  if (model) {
    const holder = list.providers.find((p) => p.model?.trim() === model)
    if (holder) return withTarget(list, overlay(holder, patch, model), list.active)
  }

  if (model && modelForcesNonChatWire(model)) {
    const current = activeProvider(list)
    if (current && normalizeWireFormat(current.wireFormat) !== wireForModel(model, 'openai_chat')) {
      return resolveByEndpoint(
        list,
        patch,
        current.baseUrl,
        wireForModel(model, current.wireFormat),
        model,
      )
    }
  }

  if (patch.provider && !named) {
    return { ok: false, reason: 'unknown provider: ' + patch.provider }
  }

  const current = activeProvider(list)
  if (!current) {
    return {
      ok: false,
      reason: patch.provider ? 'unknown provider: ' + patch.provider : 'no provider',
    }
  }
  if (model || patch.apiKey !== undefined) {
    return withTarget(list, overlay(current, patch, model), list.active)
  }
  return { ok: true, target: current, switched: false, list }
}

/**
 * Drop rows that store a forced-wire alias on the wrong protocol.
 *
 * The last remaining row is kept: deleting it would drop the only endpoint and
 * key, and the request path still rewrites the wire. Idempotent.
 */
export function repairIllegalAliasEntries(list: ProviderList): {
  list: ProviderList
  changed: boolean
} {
  const illegal = (p: ProviderEntry) =>
    modelForcesNonChatWire(p.model) &&
    normalizeWireFormat(p.wireFormat) !== wireForModel(p.model, 'openai_chat')
  if (!list.providers.some(illegal)) return { list, changed: false }
  const removed = list.providers.filter(illegal)
  const kept = list.providers.filter((p) => !illegal(p))
  if (kept.length === 0) return { list, changed: false }
  let active = list.active
  if (!kept.some((p) => p.id === active)) {
    const alias = removed.find((p) => p.model)?.model
    const forced = alias ? wireForModel(alias, 'openai_chat') : undefined
    const sibling = kept.find((p) => p.wireFormat === forced && alias && p.model === alias)
    active = sibling?.id ?? kept[0]!.id
  }
  return { list: { active, providers: kept }, changed: true }
}

/**
 * A forced-wire alias belongs to ONE row.
 *
 * The same `ccs-claude-…` alias stored on two endpoints is never a second
 * provider: it is the mark of a model-only push that landed on the active row
 * instead of the row that serves the alias. Keep the first row (the catalogue
 * that owns the name), clear the field on the rest, and point `active` at the
 * owner when the active row is one of the cleared ones — otherwise the next run
 * would keep the endpoint and borrow the flat model name.
 */
export function repairDuplicateAliasModels(list: ProviderList): {
  list: ProviderList
  changed: boolean
} {
  const owner = new Map<string, string>()
  const cleared = new Set<string>()
  let changed = false
  const providers = list.providers.map((entry) => {
    const model = entry.model?.trim()
    if (!model || !modelForcesNonChatWire(model)) return entry
    const first = owner.get(model)
    if (!first) {
      owner.set(model, entry.id)
      return entry
    }
    changed = true
    cleared.add(entry.id)
    const rest: ProviderEntry = { ...entry }
    delete rest.model
    return rest
  })
  if (!changed) return { list, changed: false }
  const lostModel = list.providers.find((p) => p.id === list.active)?.model?.trim()
  const nextActive =
    cleared.has(list.active) && lostModel ? (owner.get(lostModel) ?? list.active) : list.active
  return { list: { active: nextActive, providers }, changed: true }
}

function isProviderEntry(v: unknown): v is ProviderEntry {
  if (!v || typeof v !== 'object') return false
  const e = v as Record<string, unknown>
  if (typeof e.id !== 'string' || !e.id) return false
  if (typeof e.baseUrl !== 'string' || !e.baseUrl) return false
  if (typeof e.wireFormat !== 'string') return false
  return true
}

export type ProviderLineResult = { ok: true; entry: ProviderEntry } | { ok: false; error: string }

/**
 * `id endpoint [apiKey] [wireFormat]` — one line, and the errors name the shape.
 *
 * The wire format may be given anywhere after the endpoint (people write the key and
 * the format in either order). A token that LOOKS like a wire format but is not one
 * is refused instead of being taken as the API key: `openai_legacy` silently becoming
 * a key produces a session that answers nothing, which is far harder to diagnose than
 * a rejected line — and the mistake is invisible in the panel, where the key is drawn
 * as `••••••`.
 */
const LOOKS_LIKE_WIRE = /^(openai|anthropic|gemini|google|azure)[a-z_]*_/i

export function parseProviderLine(line: string): ProviderLineResult {
  const parts = line.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return { ok: false, error: 'add: id endpoint [apiKey] [wireFormat]' }
  const [id, endpoint, ...rest] = parts
  if (!endpoint) return { ok: false, error: `"${id}" needs an endpoint` }
  if (!/^https?:\/\//i.test(endpoint))
    return { ok: false, error: `"${endpoint}" is not an endpoint — it must start with http(s)://` }

  const DEFAULT_WIRE: LlmWireFormat = 'openai_chat'
  let apiKey: string | undefined
  let wireFormat: LlmWireFormat | null = null
  for (const token of rest) {
    if (WIRE_FORMATS.includes(token as LlmWireFormat)) {
      wireFormat = token as LlmWireFormat
      continue
    }
    if (LOOKS_LIKE_WIRE.test(token))
      return {
        ok: false,
        error: `unknown wire format "${token}" — expected ${WIRE_FORMATS.join(' | ')}`,
      }
    if (apiKey === undefined) {
      apiKey = token
      continue
    }
    return { ok: false, error: `unexpected "${token}" — usage: id endpoint [apiKey] [wireFormat]` }
  }
  return {
    ok: true,
    entry: {
      id: id!,
      label: id!,
      baseUrl: endpoint,
      wireFormat: wireFormat ?? DEFAULT_WIRE,
      ...(apiKey ? { apiKey } : {}),
    },
  }
}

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
import { LLM_PROVIDER_PRESETS } from '@waw/llm-compat'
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

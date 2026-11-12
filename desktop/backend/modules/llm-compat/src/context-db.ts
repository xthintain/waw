/**
 * Context-window knowledge base, keyed by MODEL NAME.
 *
 * The catalog that names a model ("deepseek-v4.1-flash", "claude-sonnet-5.5",
 * "grok-4.7") should not need anyone to type its context window by hand — the
 * name already says which family it belongs to, and every family has a known
 * window. Matching is therefore on the model string alone: providers may wrap
 * the real name (cc-switch aliases like `ccs-claude-workbuddy--…`), so the
 * matcher strips those prefixes and looks for the family pattern inside the
 * remaining id.
 *
 * `[1M]` SUFFIX
 *
 * A model id ending in `[1M]` (case-insensitive) is a 1M-context variant of
 * whatever precedes it — workbuddy/cc-switch serve long-context rows that way.
 * The suffix wins over the family default and is consumed, never forwarded.
 */

/** One context entry: the family pattern and the window it buys. */
const CONTEXT_DB: ReadonlyArray<{ pattern: RegExp; tokens: number }> = [
  // Gemini: pro variants first — 2M beats the 1M family default.
  { pattern: /gemini.*pro/, tokens: 2_000_000 },
  { pattern: /gemini/, tokens: 1_000_000 },
  // Claude: 4.x+ families ship 1M (sonnet via tier flag, but the id alone
  // reads as 1M on proxies); older ones stay at 200k/128k.
  { pattern: /claude-(opus|sonnet|haiku)/, tokens: 200_000 },
  // GPT-5 / o-series: 200k.
  { pattern: /gpt-5|(^|\/)o[134](-|$)/, tokens: 200_000 },
  // GPT-4.1 is a different window from 4o/turbo: 1,047,576 (the family pattern
  // below used to catch it first and cap the context at 128k, compressing at
  // ~1/10 of what the model can take).
  { pattern: /gpt-4\.1/, tokens: 1_047_576 },
  { pattern: /gpt-4(\.|-|$)/, tokens: 128_000 },
  // DeepSeek: v3/v4 chat line 128k; explicit reasoner same.
  { pattern: /deepseek/, tokens: 128_000 },
  // GLM (zhipu): 4.x 128k, 5.x 200k.
  { pattern: /glm-5/, tokens: 200_000 },
  { pattern: /glm/, tokens: 128_000 },
  // Grok: 4.x 256k, older 131k.
  { pattern: /grok/, tokens: 256_000 },
  // Qwen long-context line.
  { pattern: /qwen/, tokens: 131_072 },
  // Kimi.
  { pattern: /kimi|moonshot/, tokens: 256_000 },
  // Llama 4 default; 3.x 128k.
  { pattern: /llama-?4/, tokens: 1_048_576 },
  { pattern: /llama/, tokens: 128_000 },
  // Mistral large.
  { pattern: /mistral|mixtral/, tokens: 131_072 },
]

const ONE_M_TAG = /\[1m\]\s*$/i
/** Prefixes a proxy may prepend before the real model name. */
const ALIAS_PREFIX = /^(ccs-[a-z0-9-]+--|workbuddy\/|openrouter\/)/i

/** Long-context tier markers other than the exact `[1M]` tag. */
const TIER_TOKENS: ReadonlyArray<{ pattern: RegExp; tokens: number }> = [
  { pattern: /-1m|1m-ctx|ctx-1m|2m\b/, tokens: 1_000_000 },
]

/** Split a possibly-tagged model id into the bare name and its tag window. */
export function parseModelContextTag(modelId: string): { name: string; taggedTokens?: number } {
  const raw = modelId.trim()
  const tag = ONE_M_TAG.exec(raw)
  if (!tag) return { name: raw }
  return { name: raw.slice(0, tag.index).trim(), taggedTokens: 1_000_000 }
}

/** Strip known proxy alias prefixes so family matching sees the real name. */
export function stripAliasPrefix(name: string): string {
  let id = name.trim()
  // One layer is the norm; loop in case of doubled prefixes.
  for (let i = 0; i < 3; i++) {
    const stripped = id.replace(ALIAS_PREFIX, '')
    if (stripped === id) break
    id = stripped
  }
  return id
}

/** Look the window up by model name. `fallback` when nothing matches. */
export function lookupContextTokens(modelId: string, fallback: number): number {
  const { name, taggedTokens } = parseModelContextTag(modelId)
  if (taggedTokens) return taggedTokens
  const bare = stripAliasPrefix(name).toLowerCase()
  // Tier markers anywhere in the id ("…-1m", "…-2m") rank above family.
  for (const tier of TIER_TOKENS) {
    if (tier.pattern.test(bare)) return tier.tokens
  }
  for (const entry of CONTEXT_DB) {
    if (entry.pattern.test(bare)) return entry.tokens
  }
  return fallback
}

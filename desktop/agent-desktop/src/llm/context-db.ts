/**
 * Context-window knowledge base, keyed by MODEL NAME — desktop's local copy.
 *
 * Desktop cannot import `@waw/llm-compat` (its presets are a local fork), so
 * this mirrors `packages/llm-compat/src/context-db.ts`. The two files must
 * stay in sync: the same model id has one window, wherever it is normalized.
 *
 * Matching is on the model string alone: providers may wrap the real name
 * (cc-switch aliases like `ccs-claude-workbuddy--…`), so the matcher strips
 * those prefixes and looks for the family pattern inside the remaining id.
 * A `[1M]` suffix is a 1M-context variant and wins over the family default.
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

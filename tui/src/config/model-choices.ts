/**
 * `/model` — choosing WHICH model of the active provider.
 *
 * Kept apart from `/config` on purpose: that panel answers "which provider", this
 * answers "which model of it", and merging them would make one screen where the row you
 * want is under a heading that changes meaning when you switch provider.
 *
 * WHERE THE LIST COMES FROM, and why all three sources:
 *
 *   · the provider's own `model` — the one in force, which must always be offered even
 *     if nothing else knows about it;
 *   · the preset's `defaultModel` for that provider id — a sensible starting point that
 *     costs no network call, so `/model` opens INSTANTLY;
 *   · the provider's `/models` endpoint, fetched in the background (llm-compat's
 *     `probeRemoteModels` already handles the four baseUrl shapes and the auth styles).
 *
 * A slash command that blocks on a network round trip before drawing anything is a
 * slash command people stop using, so the first two fill the list and the third refreshes
 * it — and a failure to reach the endpoint is reported as a NOTE, not as an empty list,
 * because "the endpoint is down" and "this provider offers nothing" are different facts.
 */
import { buildModelsListUrl } from '@waw/llm-compat'
import type { LlmWireFormat } from '@waw/llm-compat'
import { providerChoices } from './provider-choices.js'
import type { ProviderChoice, ProviderEntry } from './provider-choices.js'

/** One model row. */
export interface ModelChoice {
  id: string
  /** Where it came from — the panel says so rather than pretending all rows are equal. */
  source: 'in force' | 'preset' | 'endpoint'
}

/**
 * The models to offer, before any network call: what is in force, then the preset's
 * default for this provider. Deduplicated, in that order — the model in use is the one
 * the user expects to see first.
 */
export function knownModels(
  provider: ProviderEntry,
  presets: readonly ProviderChoice[] = providerChoices(),
): ModelChoice[] {
  const out: ModelChoice[] = []
  const seen = new Set<string>()
  const add = (id: string | undefined, source: ModelChoice['source']) => {
    if (!id || seen.has(id)) return
    seen.add(id)
    out.push({ id, source })
  }
  add(provider.model, 'in force')
  add(presets.find((p) => p.id === provider.id)?.model, 'preset')
  return out
}

/** Merge a fetched list into what we already had, keeping the known rows first. */
export function mergeFetched(
  known: readonly ModelChoice[],
  fetched: readonly string[],
): ModelChoice[] {
  const out = [...known]
  const seen = new Set(known.map((m) => m.id))
  for (const id of fetched) {
    if (seen.has(id)) continue
    seen.add(id)
    out.push({ id, source: 'endpoint' })
  }
  return out
}

/** Filter by substring, the same rule the palette and the picker use. */
export function filterModels(models: readonly ModelChoice[], query: string): ModelChoice[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...models]
  return models.filter((m) => m.id.toLowerCase().includes(q))
}

/** The endpoint a probe would hit, so the panel can say what it is waiting on. */
export function modelsEndpoint(provider: ProviderEntry): string {
  return buildModelsListUrl(provider.baseUrl, provider.wireFormat as LlmWireFormat)
}

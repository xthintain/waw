import { inferModelConfigDefaults } from './defaults'
import { DEFAULT_MODEL_CAPABILITIES, type DesktopModel, type DesktopProvider } from './types'

/**
 * The advanced fields the config sheet can edit, plus the values the shell
 * would derive for this model name. Kept in one place so "auto" on the row and
 * the "restore auto" button cannot disagree.
 */
export type AutoModelConfig = Pick<
  DesktopModel,
  | 'capabilities'
  | 'contextTokens'
  | 'compressThresholdTokens'
  | 'maxOutputTokens'
  | 'reasoningEnabled'
  | 'reasoningDialect'
  | 'supportedReasoningEfforts'
  | 'defaultReasoningEffort'
>

export function deriveModelConfig(
  model: Pick<DesktopModel, 'modelId'>,
  provider?: Pick<DesktopProvider, 'presetId' | 'wireFormat'>,
): AutoModelConfig {
  const derived = inferModelConfigDefaults({
    modelId: model.modelId,
    presetId: provider?.presetId,
    wireFormat: provider?.wireFormat,
  })
  return {
    capabilities: { ...DEFAULT_MODEL_CAPABILITIES },
    contextTokens: derived.contextTokens,
    compressThresholdTokens: derived.compressThresholdTokens,
    maxOutputTokens: derived.maxOutputTokens,
    reasoningEnabled: derived.reasoningEnabled,
    reasoningDialect: derived.reasoningDialect,
    supportedReasoningEfforts: derived.supportedReasoningEfforts,
    defaultReasoningEffort: derived.defaultReasoningEffort,
  }
}

function sameEfforts(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const left = [...a].sort().join('|')
  const right = [...b].sort().join('|')
  return left === right
}

/**
 * True while every advanced field still equals what the model name implies —
 * i.e. the user has not overridden anything. Effort-map overrides count as
 * custom because there is no derived value to compare against.
 */
export function isModelAuto(
  model: DesktopModel,
  provider?: Pick<DesktopProvider, 'presetId' | 'wireFormat'>,
): boolean {
  const expected = deriveModelConfig(model, provider)
  return (
    model.capabilities.chat === expected.capabilities.chat &&
    model.capabilities.vision === expected.capabilities.vision &&
    model.capabilities.imageGeneration === expected.capabilities.imageGeneration &&
    model.contextTokens === expected.contextTokens &&
    model.compressThresholdTokens === expected.compressThresholdTokens &&
    model.maxOutputTokens === expected.maxOutputTokens &&
    model.reasoningEnabled === expected.reasoningEnabled &&
    model.reasoningDialect === expected.reasoningDialect &&
    sameEfforts(model.supportedReasoningEfforts, expected.supportedReasoningEfforts) &&
    model.defaultReasoningEffort === expected.defaultReasoningEffort &&
    Object.keys(model.reasoningEffortMap).length === 0
  )
}

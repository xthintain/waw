import type { WorkflowObjectInfo } from '@waw/shared-types'
import type { CanvasIoType, CanvasNodeDef } from './types'

type InputExtra = {
  default?: unknown
  options?: unknown
  multiline?: unknown
}

type InputSpec = [CanvasIoType, InputExtra?]

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function isInputSpec(value: unknown): value is InputSpec {
  return Array.isArray(value) && typeof value[0] === 'string'
}

function parseInputs(
  rawInputs: Record<string, unknown>,
  required: boolean,
): CanvasNodeDef['inputs'] {
  return Object.entries(rawInputs)
    .filter((entry): entry is [string, InputSpec] => isInputSpec(entry[1]))
    .map(([name, spec]) => {
      const extra = asRecord(spec[1]) as InputExtra
      const options = Array.isArray(extra.options)
        ? extra.options.filter((option): option is string => typeof option === 'string')
        : undefined

      return {
        name,
        type: spec[0],
        required,
        ...(Object.prototype.hasOwnProperty.call(extra, 'default')
          ? { default: extra.default }
          : {}),
        ...(options ? { options } : {}),
        ...(typeof extra.multiline === 'boolean' ? { multiline: extra.multiline } : {}),
      }
    })
}

function parseOutputs(rawTypes: unknown, rawNames: unknown): CanvasNodeDef['outputs'] {
  const types = Array.isArray(rawTypes) ? rawTypes : []
  const names = Array.isArray(rawNames) ? rawNames : []

  return types
    .filter((type): type is string => typeof type === 'string')
    .map((type, index) => ({
      name: typeof names[index] === 'string' ? names[index] : String(index),
      type,
    }))
}

export function parseObjectInfo(info: WorkflowObjectInfo): CanvasNodeDef[] {
  return Object.entries(info).map(([fallbackClassType, rawDef]) => {
    const def = asRecord(rawDef)
    const input = asRecord(def.input)

    return {
      classType: typeof def.class_type === 'string' ? def.class_type : fallbackClassType,
      displayName: typeof def.display_name === 'string' ? def.display_name : fallbackClassType,
      category: typeof def.category === 'string' ? def.category : '',
      description: typeof def.description === 'string' ? def.description : '',
      inputs: [
        ...parseInputs(asRecord(input.required), true),
        ...parseInputs(asRecord(input.optional), false),
      ],
      outputs: parseOutputs(def.output, def.output_name),
    }
  })
}

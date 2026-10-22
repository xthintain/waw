import type { NodeKind } from '../kind'
import { Agent } from './agent'
import { InputBoolean, InputFloat, InputInt, InputJson, InputText } from './inputs'
import { JsonGet } from './json-get'
import { Note } from './note'
import { Output } from './output'
import { Switch } from './switch'
import { TextCombine } from './text-combine'
import { TextTemplate } from './text-template'
import { Tool } from './tool'

/** 内置节点唯一清单；顺序见 implementation plan */
export const ALL_NODE_KINDS: NodeKind[] = [
  InputText,
  InputJson,
  InputInt,
  InputFloat,
  InputBoolean,
  Agent,
  Tool,
  Output,
  TextCombine,
  TextTemplate,
  JsonGet,
  Switch,
  Note,
]

export function listFillableKinds(): NodeKind[] {
  return ALL_NODE_KINDS.filter((k) => k.fillable === true)
}

export function fillableClassTypes(): Set<string> {
  return new Set(listFillableKinds().map((k) => k.def.class_type))
}

export function fillValueTypeFor(classType: string): NodeKind['fillValueType'] | undefined {
  const kind = ALL_NODE_KINDS.find((k) => k.def.class_type === classType)
  return kind?.fillable ? kind.fillValueType : undefined
}

// 节点注册表（轻量）：仅依赖 NodeKind 类型，不 import 各节点实现。
// 供 fill-slots 等图形层使用，避免「fill-slots → kinds → agent → buildAgentSystemPrompt → workflow-session-tools → fill-slots」循环依赖。
import type { NodeKind } from '../kind'

let kindsCache: NodeKind[] | null = null

/** 内置节点唯一清单（延迟加载：首次调用时才 import 实现，避免模块加载期成环）。 */
// 延迟加载：fill-slots 只 import registry（轻量），agent.ts 等节点实现只在首次
// 调用时才被引入，避免模块加载期成环。这里用动态 import 适配 ESM/tsx。
let kindsPromise: Promise<NodeKind[]> | null = null
export async function allNodeKinds(): Promise<NodeKind[]> {
  if (kindsCache) return kindsCache
  kindsPromise ??= import('./index').then((m) => m.ALL_NODE_KINDS)
  kindsCache = await kindsPromise
  return kindsCache
}

export async function listFillableKinds(): Promise<NodeKind[]> {
  return (await allNodeKinds()).filter((k) => k.fillable === true)
}

export async function fillableClassTypes(): Promise<Set<string>> {
  return new Set((await listFillableKinds()).map((k) => k.def.class_type))
}

export async function fillValueTypeFor(
  classType: string,
): Promise<NodeKind['fillValueType'] | undefined> {
  const kind = (await allNodeKinds()).find((k) => k.def.class_type === classType)
  return kind?.fillable ? kind.fillValueType : undefined
}

/** 测试用：清空缓存 */
export function resetKindsCache(): void {
  kindsCache = null
}

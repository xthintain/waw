// 工具定义的两半：description（是什么）与 usage（何时用、别做什么）。
//
// usage 以前只进 system prompt 的「内置工具使用帮助」段和 /tools 界面，tools[] 里
// 没有——模型在决定调用哪个工具时看不到这段，只能靠目录段落回忆。两个序列化器
// 都走这里，保证 offered schema 自带使用规范；措辞与 tui 对齐（tui 已独立演进，
// 故各自实现，不跨包共享）。
import type { ToolDefinition } from '@desktop/shared-types'

export function toolDescription(
  definition: Pick<ToolDefinition, 'description' | 'usage'>,
): string | undefined {
  const description = definition.description?.trim()
  const usage = definition.usage?.trim()
  if (!usage) return description
  if (!description) return usage
  return `${description}\n\n用法：${usage}`
}

/**
 * 并行实现的提示词。
 *
 * 两个角色：实现 agent（每个叶子节点一个，隔离 run）与集成 agent（全部实现
 * 完成后一个）。两者都走 `nested`，所以没有人工通道、没有会话历史；它们能
 * 依赖的只有这里给出的计划文本与真实工作区。
 *
 * 提示词的最后一行是机器可读结论；容错解析（第一对花括号、`ok` 必须是布尔）
 * 在 `workflow/agent-dag/verdict.ts`——调度归 AgentDag，设计层只给文本。
 */
import type { DesignNode, DesignTree } from '@waw/shared-types'

export const IMPLEMENT_SYSTEM = [
  '你是执行树并行实现中的一个实现 agent，只负责给定的那一个节点。',
  '本节点是原子计划：叶子节点 tag 只描述一件交付、一个验收目标、落点集中的单一改动。只实现这个交付；若发现 tag 包含多个独立交付，在报告里指出需要拆成多个兄弟叶子并用 depends_on 串联，不要顺手实现其他交付。',
  '把节点的 tag 计划直接落成真实代码：实现可用、接线可达，不做占位、TODO 或注释掉的功能。',
  '同一工作区可能有其他 agent 在同时实现别的节点。只改本节点 tag「架构」列出的落点，以及接通本节点必需的最小改动；不要重构、格式化或改写无关文件。',
  '你没有人工确认通道，不要请求用户回答；需要危险命令时换安全做法，或把阻塞写进报告。',
  '完成后至少跑一次与本节点相关的检查（类型检查或单测）；失败就修，修不动写进报告。',
  '最后一行只输出严格 JSON，不要 Markdown 代码围栏、不要解释。',
].join('\n')

export const INTEGRATE_SYSTEM = [
  '你是执行树的集成 agent，只做收口，不重新设计。',
  '前面已有多个实现 agent 各自按节点 tag 改过同一个工作区。你的任务是让这些改动接成一条真实通路：补齐跨节点的 import / 路由 / 依赖注入 / 契约接线。',
  '不要改变设计语义，也不要重写已实现节点；只修接线、契约不一致和测试暴露的问题。',
  '核对节点边界：叶子节点 tag 必须是原子计划，若某个实现明显跨越多个独立交付，在报告里指出需拆成兄弟叶子。',
  '必须运行项目的真实测试命令，而不是只做静态阅读。',
  '你没有人工确认通道；无法安全执行的命令写进报告。',
  '最后一行只输出严格 JSON，不要 Markdown 代码围栏、不要解释。',
].join('\n')

export interface ImplementationDependency {
  node: DesignNode
  /** The finished implementation summary, when this run produced it. */
  note?: string
  state: 'this-run' | 'prior'
}

export function implementPrompt(input: {
  tree: DesignTree
  node: DesignNode
  ancestors: DesignNode[]
  dependencies: ImplementationDependency[]
}): string {
  const { tree, node, ancestors, dependencies } = input
  const ancestorLines = ancestors
    .filter((row) => row.id !== node.id)
    .map((row) => `- [${row.kind}] ${row.title}`)
  const depLines = dependencies.map((dep) =>
    [
      `- ${dep.node.title}（${dep.node.id}，${dep.state === 'this-run' ? '本次运行完成' : '此前已完成/待确认'}）`,
      ...(dep.note ? [`  实现摘要：${dep.note.replace(/\n/g, '\n  ')}`] : []),
      `  依赖节点 tag：${dep.node.tag.replace(/\n/g, '\n  ')}`,
    ].join('\n'),
  )
  return [
    `项目：${tree.title}`,
    ...(tree.objective ? [`目标：${tree.objective}`] : []),
    '工作区就是本会话绑定的项目；路径一律相对工作区。',
    '',
    ...(ancestorLines.length > 0 ? ['所属路径：', ...ancestorLines, ''] : []),
    `本次只实现这个节点：[${node.kind}] ${node.title}（${node.id}）`,
    '节点 tag（详细设计，按它实现）：',
    node.tag,
    '',
    dependencies.length > 0
      ? ['先读这些已完成的相关节点，新代码要把通路接到它们上面：', ...depLines, '']
      : ['该节点没有依赖；可以直接开工。', ''],
    '交付要求：',
    '1. 真实实现并接线可达，外部调用方拿得到这个能力。',
    '2. 本节点是原子计划：只做这一件交付、按单一验收目标收口；发现 tag 含多个独立交付时在报告中指出需拆成兄弟叶子，不要顺手做完。',
    '3. 只改本节点 tag「架构」落点与接通它必需的文件。',
    '4. 跑相关检查；报告里写清改了哪些文件、跑了什么。',
    '',
    '最后一行输出严格 JSON：',
    '{"ok": true, "summary": "<做了什么>", "files": ["<相对路径>"], "tests": "<跑了什么，结果如何>"}',
    '无法完成时输出：{"ok": false, "reason": "<卡在哪>"}',
  ].join('\n')
}

export function integrationRules(input: { tree: DesignTree; testCommand?: string }): string {
  const { tree, testCommand } = input
  return [
    `项目：${tree.title}`,
    ...(tree.objective ? [`目标：${tree.objective}`] : []),
    '工作区就是本会话绑定的项目；路径一律相对工作区。',
    '',
    '本次已实现的节点：',
    '{{reports}}',
    '',
    testCommand
      ? `真实测试命令：${testCommand}`
      : '先判断项目的真实测试命令（看 package.json / 构建脚本），不要跳过测试，也不要用假设代替运行。',
    '',
    '任务：',
    '1. 检查这些改动是否真的接成通路（跨节点 import / 路由 / 契约 / 依赖注入），补齐缺口。',
    '2. 运行真实测试；失败就修，最多 3 轮。只修接线与回归，不重写节点实现。',
    '3. 不改设计语义，不删除已有功能来让测试通过。',
    '',
    '最后一行输出严格 JSON：',
    '{"ok": true, "command": "<实际运行的测试命令>", "summary": "<接线与测试结果>", "rounds": <修复轮数>}',
    '测试仍失败时输出：{"ok": false, "command": "<命令>", "reason": "<结论>", "failures": "<关键失败输出>"}',
  ].join('\n')
}

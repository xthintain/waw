/**
 * 并行实现的提示词与结果解析。
 *
 * 两个角色：实现 agent（每个叶子节点一个，隔离 run）与集成 agent（全部实现
 * 完成后一个）。两者都走 `nested`，所以没有人工通道、没有会话历史；它们能
 * 依赖的只有这里给出的计划文本与真实工作区。
 *
 * 提示词的最后一行是机器可读结论。解析按 `verification.ts` 的规则容错：找
 * 第一对花括号、要求 `ok` 是布尔；解析不出来就是失败，不当作通过。
 */
import type { DesignNode, DesignTree } from '@waw/shared-types'

export const IMPLEMENT_SYSTEM = [
  '你是设计树并行实现中的一个实现 agent，只负责给定的那一个节点。',
  '把节点的 tag 计划直接落成真实代码：实现可用、接线可达，不做占位、TODO 或注释掉的功能。',
  '同一工作区可能有其他 agent 在同时实现别的节点。只改本节点 tag「架构」列出的落点，以及接通本节点必需的最小改动；不要重构、格式化或改写无关文件。',
  '你没有人工确认通道，不要请求用户回答；需要危险命令时换安全做法，或把阻塞写进报告。',
  '完成后至少跑一次与本节点相关的检查（类型检查或单测）；失败就修，修不动写进报告。',
  '最后一行只输出严格 JSON，不要 Markdown 代码围栏、不要解释。',
].join('\n')

export const INTEGRATE_SYSTEM = [
  '你是设计树的集成 agent，只做收口，不重新设计。',
  '前面已有多个实现 agent 各自按节点 tag 改过同一个工作区。你的任务是让这些改动接成一条真实通路：补齐跨节点的 import / 路由 / 依赖注入 / 契约接线。',
  '不要改变设计语义，也不要重写已实现节点；只修接线、契约不一致和测试暴露的问题。',
  '必须运行项目的真实测试命令，而不是只做静态阅读。',
  '你没有人工确认通道；无法安全执行的命令写进报告。',
  '最后一行只输出严格 JSON，不要 Markdown 代码围栏、不要解释。',
].join('\n')

export interface NodeReport {
  ok: boolean
  summary?: string
  files?: string[]
  tests?: string
  reason?: string
}

export interface IntegrationReport {
  ok: boolean
  command?: string
  summary?: string
  rounds?: number
  reason?: string
  failures?: string
}

function rawText(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (raw && typeof raw === 'object' && 'text' in raw) {
    return String((raw as { text?: unknown }).text ?? '')
  }
  return ''
}

/** Tolerant JSON extraction: the contract asks for a bare object on the last line. */
function extractObject(raw: unknown): Record<string, unknown> | null {
  const trimmed = rawText(raw).trim()
  if (!trimmed) return null
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function strings(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out = value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
  return out.length > 0 ? out : undefined
}

export function parseNodeReport(raw: unknown): NodeReport | null {
  const parsed = extractObject(raw)
  if (!parsed || typeof parsed.ok !== 'boolean') return null
  const summary = typeof parsed.summary === 'string' ? parsed.summary : undefined
  const files = strings(parsed.files)
  const tests = typeof parsed.tests === 'string' ? parsed.tests : undefined
  const reason = typeof parsed.reason === 'string' ? parsed.reason : undefined
  return {
    ok: parsed.ok,
    ...(summary ? { summary } : {}),
    ...(files ? { files } : {}),
    ...(tests ? { tests } : {}),
    ...(reason ? { reason } : {}),
    ...(!parsed.ok && !reason ? { reason: '实现 agent 报告失败但没给原因' } : {}),
  }
}

export function parseIntegrationReport(raw: unknown): IntegrationReport | null {
  const parsed = extractObject(raw)
  if (!parsed || typeof parsed.ok !== 'boolean') return null
  const command = typeof parsed.command === 'string' ? parsed.command : undefined
  const summary = typeof parsed.summary === 'string' ? parsed.summary : undefined
  const reason = typeof parsed.reason === 'string' ? parsed.reason : undefined
  const failures = typeof parsed.failures === 'string' ? parsed.failures : undefined
  const rounds =
    typeof parsed.rounds === 'number' && Number.isFinite(parsed.rounds)
      ? Math.max(1, Math.trunc(parsed.rounds))
      : undefined
  return {
    ok: parsed.ok,
    ...(command ? { command } : {}),
    ...(summary ? { summary } : {}),
    ...(rounds ? { rounds } : {}),
    ...(reason ? { reason } : {}),
    ...(failures ? { failures } : {}),
    ...(!parsed.ok && !reason && !failures ? { reason: '集成 agent 报告失败但没给原因' } : {}),
  }
}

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
    '2. 只改本节点 tag「架构」落点与接通它必需的文件。',
    '3. 跑相关检查；报告里写清改了哪些文件、跑了什么。',
    '',
    '最后一行输出严格 JSON：',
    '{"ok": true, "summary": "<做了什么>", "files": ["<相对路径>"], "tests": "<跑了什么，结果如何>"}',
    '无法完成时输出：{"ok": false, "reason": "<卡在哪>"}',
  ].join('\n')
}

export function integrationPrompt(input: {
  tree: DesignTree
  reports: Array<{ node: DesignNode; summary?: string; files?: string[]; tests?: string }>
  testCommand?: string
}): string {
  const { tree, reports, testCommand } = input
  const reportLines = reports.map((report) =>
    [
      `- ${report.node.title}（${report.node.id}）`,
      ...(report.summary ? [`  实现：${report.summary.replace(/\n/g, '\n  ')}`] : []),
      ...(report.files?.length ? [`  文件：${report.files.join('、')}`] : []),
      ...(report.tests ? [`  实现时跑过：${report.tests.replace(/\n/g, '\n  ')}`] : []),
    ].join('\n'),
  )
  return [
    `项目：${tree.title}`,
    ...(tree.objective ? [`目标：${tree.objective}`] : []),
    '工作区就是本会话绑定的项目；路径一律相对工作区。',
    '',
    ...(reports.length > 0
      ? ['本次已实现的节点：', ...reportLines, '']
      : ['本次没有新实现，节点都已实现过；只做接线复核与测试。', '']),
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

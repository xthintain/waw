/**
 * 完整性验证：每个 feature 一个只读 Agent 节点，并发核对其后代是否真的按 tag
 * 实现，结论汇总成 passed / failed。
 *
 * 图是 `Agent → Output`，`Output.key` 用 feature 的节点 id，于是 run.outputs
 * 直接按节点取结论。资源上限在 `RESOURCES`：并发 4、900s、禁网、不唤醒——
 * 验证是 `cmd::design::verify` 的同步等待，结果回到工具，不需要再叫醒会话。
 *
 * 模型调用是唯一昂贵的一步，所以结构检查（免费）已在 service 里先跑过，这里
 * 只处理「代码里到底实现了没有」。
 */
import type { DesignIssue, DesignNode, DesignTree } from '@waw/shared-types'
import type { WorkflowPrompt } from '../workflow/types.js'
import type { DesignVerifier, DesignVerifierOutcome } from './service.js'

/** The slice of the workflow module's run registry this module needs. */
export interface DesignWorkflowPort {
  start(input: {
    sessionId: string
    prompt: WorkflowPrompt
    label?: string
    resources?: {
      timeoutSec?: number
      maxConcurrent?: number
      network?: 'allow' | 'deny'
      notify?: 'none' | 'wake'
    }
  }): { id: string }
  wait(runId: string): Promise<{
    status: string
    outputs?: Record<string, unknown>
    error?: string
  }>
}

const RESOURCES = {
  timeoutSec: 900,
  maxConcurrent: 4,
  network: 'deny' as const,
  notify: 'none' as const,
}

const SYSTEM_PROMPT = [
  '你是设计完整性验证员，只读。',
  '核对工作区中的真实代码/文件，判断给定的每一项能力或描述是否已经按其 tag 实现。',
  '不要修改、创建或删除任何文件；不要执行会改变状态的命令。',
  '只输出一行严格 JSON，不要 Markdown 代码围栏、不要解释。',
].join('\n')

function featurePrompt(tree: DesignTree, feature: DesignNode): string {
  const descendants: DesignNode[] = []
  const collect = (id: string) => {
    for (const node of tree.nodes.filter((row) => row.parentId === id)) {
      descendants.push(node)
      collect(node.id)
    }
  }
  collect(feature.id)
  const checks = descendants
    .filter((node) => node.kind === 'capability' || node.kind === 'description')
    .map(
      (node) =>
        `- nodeId=${node.id} [${node.kind}] ${node.title}\n  tag: ${node.tag.replace(/\n/g, '\n  ')}`,
    )
  return [
    `项目：${tree.title}${tree.objective ? `\n目标：${tree.objective}` : ''}`,
    // The run is bound to the conversation, so the agent's cwd is that
    // conversation's project. Naming an absolute root here would name the
    // host's start directory instead, and the agent would look in the wrong place.
    '在本会话绑定的工作区中按相对路径核对。',
    `本次要验证的功能：${feature.title}`,
    `功能的 tag：${feature.tag.replace(/\n/g, '\n')}`,
    '',
    '应实现的能力/描述（逐个核对）：',
    ...(checks.length > 0 ? checks : ['（该功能没有 capability/description 子节点）']),
    '',
    '对每一项判断：工作区里是否已有对应实现（文件/函数/接线可达，不是占位或注释）。',
    '输出严格 JSON：',
    '{"ok": true|false, "missing": [{"nodeId": "<上面的 nodeId>", "what": "<缺什么>"}], "evidence": "<关键 file:line 证据，可多行>"}',
    '所有项都已实现时 ok=true、missing=[]。',
  ].join('\n')
}

/** Build the graph: one Agent per feature, each wired to its own Output slot. */
export function buildVerificationPrompt(tree: DesignTree): {
  prompt: WorkflowPrompt
  featureIds: string[]
} {
  const prompt: WorkflowPrompt = {}
  const featureIds: string[] = []
  tree.nodes
    .filter((node) => node.kind === 'feature')
    .forEach((feature, index) => {
      const agentId = `agent_${index + 1}`
      const outId = `out_${index + 1}`
      featureIds.push(feature.id)
      prompt[agentId] = {
        class_type: 'Agent',
        inputs: {
          prompt: featurePrompt(tree, feature),
          system: SYSTEM_PROMPT,
        },
        _meta: { title: `验证 · ${feature.title}` },
      }
      prompt[outId] = {
        class_type: 'Output',
        inputs: { value: [agentId, 0], key: feature.id },
        _meta: { title: `结论 · ${feature.title}` },
      }
    })
  return { prompt, featureIds }
}

/** Tolerate a fenced or chatty reply; the contract asks for bare JSON. */
export function parseVerdict(raw: unknown): {
  ok: boolean
  missing: Array<{ nodeId?: string; what?: string }>
  evidence?: string
} | null {
  const text =
    typeof raw === 'string'
      ? raw
      : raw && typeof raw === 'object' && 'text' in raw
        ? String((raw as { text?: unknown }).text ?? '')
        : ''
  const trimmed = text.trim()
  if (!trimmed) return null
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>
    if (typeof parsed.ok !== 'boolean') return null
    const missing = Array.isArray(parsed.missing)
      ? parsed.missing.map((row) => {
          const item = (row ?? {}) as Record<string, unknown>
          return {
            ...(typeof item.nodeId === 'string' ? { nodeId: item.nodeId } : {}),
            ...(typeof item.what === 'string' ? { what: item.what } : {}),
          }
        })
      : []
    return {
      ok: parsed.ok,
      missing,
      ...(typeof parsed.evidence === 'string' ? { evidence: parsed.evidence } : {}),
    }
  } catch {
    return null
  }
}

/**
 * Turn a finished run into the tree's verdict.
 *
 * A feature whose reply could not be parsed is `no_verdict`, not a pass: the
 * whole point of this gate is that silence never counts as proof.
 */
export function verdictOf(
  tree: DesignTree,
  run: { status: string; outputs?: Record<string, unknown>; error?: string },
): DesignVerifierOutcome {
  const featureIds = tree.nodes.filter((node) => node.kind === 'feature').map((node) => node.id)
  if (run.status !== 'completed') {
    return {
      ok: false,
      checked: 0,
      issues: [
        {
          code: 'no_verdict',
          message: `验证工作流 ${run.status}${run.error ? `：${run.error}` : ''}`,
        },
      ],
      ...(run.error ? { error: run.error } : {}),
    }
  }
  const issues: DesignIssue[] = []
  let checked = 0
  const outputs = run.outputs ?? {}
  for (const featureId of featureIds) {
    const feature = tree.nodes.find((node) => node.id === featureId)
    if (!feature) continue
    const verdict = parseVerdict(outputs[featureId])
    if (!verdict) {
      issues.push({
        nodeId: featureId,
        code: 'no_verdict',
        message: `「${feature.title}」的验证没有返回可解析结论`,
      })
      continue
    }
    checked += 1
    if (verdict.ok && verdict.missing.length === 0) continue
    if (verdict.missing.length === 0) {
      issues.push({
        nodeId: featureId,
        code: 'not_implemented',
        message: `「${feature.title}」未实现${verdict.evidence ? `：${verdict.evidence}` : ''}`,
      })
      continue
    }
    for (const missing of verdict.missing) {
      const targetId =
        missing.nodeId && tree.nodes.some((n) => n.id === missing.nodeId)
          ? missing.nodeId
          : featureId
      const title = tree.nodes.find((node) => node.id === targetId)?.title ?? feature.title
      issues.push({
        nodeId: targetId,
        code: 'not_implemented',
        message: `「${title}」${missing.what ? `：${missing.what}` : '未按其 tag 实现'}`,
      })
    }
  }
  return { ok: issues.length === 0, checked, issues }
}

export function createWorkflowDesignVerifier(
  port: () => DesignWorkflowPort | undefined,
): DesignVerifier {
  return {
    async start(tree, sessionId) {
      const runs = port()
      if (!runs) {
        return { ok: false, error: 'workflow 模块未开启（/modules 打开 workflow 后重试）' }
      }
      const { prompt } = buildVerificationPrompt(tree)
      if (Object.keys(prompt).length === 0) {
        return { ok: false, error: '设计树里没有 feature 节点，无从验证' }
      }
      const run = runs.start({
        sessionId,
        prompt,
        label: `设计完整性验证 · ${tree.title}`,
        resources: RESOURCES,
      })
      return {
        ok: true,
        runId: run.id,
        result: runs.wait(run.id).then((summary) => verdictOf(tree, summary)),
      }
    },
  }
}

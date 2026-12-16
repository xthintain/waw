/**
 * 完整性验证：每个需要核对的功能一个只读 Agent 节点，并发核对其后代是否真的
 * 按 tag 实现，结论汇总成 passed / failed。
 *
 * 验证是增量的：service 只把「子树指纹变了」或「上次没通过」的 feature 传进来，
 * 其余功能的结论按 `carried` 原样带过去。这里的职责只覆盖本次要跑的功能。
 *
 * 图是 `Agent → Output`，`Output.key` 用 feature 的节点 id，于是 run.outputs
 * 直接按节点取结论。资源上限在 `RESOURCES`：并发 4、900s、禁网、不唤醒——
 * 验证是 `cmd::design::verify` 的同步等待，结果回到工具，不需要再叫醒会话。
 *
 * 模型调用是唯一昂贵的一步，所以结构检查（免费）已在 service 里先跑过，这里
 * 只处理「代码里到底实现了没有」。
 */
import type { DesignIssue, DesignNode, DesignTree, DesignVerifiedFeature } from '@waw/shared-types'
import type { DesignVerifier, DesignVerifierOutcome, DesignVerifierScope } from './service.js'
import { isSafeRelativePath, pathExistsInRoot } from './code-digest.js'
import { featureFingerprint, subtreeOf } from './tree.js'

/**
 * The workflow module's graph shape, declared structurally here instead of
 * importing the workflow plugin (same local-port arrangement as
 * `DesignWorkflowPort` below).
 */
export interface DesignWorkflowNode {
  class_type: string
  inputs?: Record<string, unknown>
  _meta?: { title?: string }
}

/** ComfyUI API format: nodeId → node. */
export type DesignWorkflowPrompt = Record<string, DesignWorkflowNode>

/** The slice of the workflow module's run registry this module needs. */
export interface DesignWorkflowPort {
  start(input: {
    sessionId: string
    prompt: DesignWorkflowPrompt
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
  cancel?(runId: string): boolean | Promise<boolean>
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
  '叶子节点 tag 必须是原子计划（一件交付、一个验收目标、落点集中；多件事拆成兄弟叶子并用 depends_on 串联）；若某项实现明显跨越多个独立交付，在 evidence 里指出计划需拆分。',
  '不要修改、创建或删除任何文件；不要执行会改变状态的命令。',
  '通过（ok=true）必须在 evidence 里列出实际核对过的工作区相对路径与行号（如 "src/a.ts:10-25"），空口自报不计。',
  '只输出一行严格 JSON，不要 Markdown 代码围栏、不要解释。',
].join('\n')

/** Every feature node, in tree order — the unit verification works in. */
export function verifiableFeatures(tree: DesignTree): DesignNode[] {
  return tree.nodes.filter((node) => node.kind === 'feature')
}

function featurePrompt(tree: DesignTree, feature: DesignNode): string {
  const checks = subtreeOf(tree, feature.id)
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
    `功能的 tag：${feature.tag}`,
    '',
    '应实现的能力/描述（逐个核对）：',
    ...(checks.length > 0 ? checks : ['（该功能没有 capability/description 子节点）']),
    '',
    '对每一项判断：工作区里是否已有对应实现（文件/函数/接线可达，不是占位或注释）。',
    '叶子节点 tag 必须是原子计划：一件交付、一个验收目标、落点集中；多件事应拆成兄弟叶子并用 depends_on 串联。',
    '输出严格 JSON：',
    '{"ok": true|false, "missing": [{"nodeId": "<上面的 nodeId>", "what": "<缺什么>"}], "evidence": ["relative/path.ts:10-25", ...]}',
    'ok=true 时 evidence 必填且非空：列出实际核对过的工作区相对路径与行号（格式 relative/path.ts:start-end），声称的文件必须真实存在。',
    '所有项都已实现时 ok=true、missing=[]。',
  ].join('\n')
}

/**
 * Build the graph for the given features: one Agent + Output pair each.
 *
 * Defaults to the whole tree, but incremental verification passes only the
 * features that actually need a fresh check.
 */
export function buildVerificationPrompt(
  tree: DesignTree,
  features: DesignNode[] = verifiableFeatures(tree),
): {
  prompt: DesignWorkflowPrompt
  featureIds: string[]
} {
  const prompt: DesignWorkflowPrompt = {}
  const featureIds: string[] = []
  features.forEach((feature, index) => {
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

export interface VerdictEvidenceOptions {
  /** Optional existence check against the workspace (pure tests omit it). */
  pathExists?: (relPath: string) => boolean
}

export interface ParsedVerdict {
  ok: boolean
  missing: Array<{ nodeId?: string; what?: string }>
  evidence?: string
  /** Relative workspace paths named in evidence (suffixes stripped, `..` rejected). */
  evidencePaths: string[]
  /** Present when a claimed pass was downgraded for missing/unverifiable evidence. */
  insufficientEvidence?: string
}

const EVIDENCE_ABBREVIATIONS = new Set(['e.g', 'i.e', 'etc'])

/** Extract relative workspace paths from evidence strings, stripping `:line`/`:a-b`. */
export function extractEvidencePaths(items: readonly string[]): string[] {
  const out: string[] = []
  for (const rawItem of items) {
    const item = rawItem.replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+/g, ' ')
    for (const match of item.matchAll(
      /[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)+|[A-Za-z0-9_.-]+\.[A-Za-z][A-Za-z0-9]{0,9}/g,
    )) {
      let token = (match[0] ?? '').replace(/[.,;:!?，。；：、)）\]}"'`]+$/u, '')
      token = token.replace(/#.*$/, '').replace(/:\d+(?::\d+)?(?:-\d+)?$/, '')
      token = token.replace(/\\/g, '/').replace(/^\.\//, '')
      if (!token || EVIDENCE_ABBREVIATIONS.has(token.toLowerCase())) continue
      if (!isSafeRelativePath(token)) continue
      if (!out.includes(token)) out.push(token)
    }
  }
  return out
}

function evidenceStringsOf(raw: unknown): string[] {
  if (typeof raw === 'string') return raw.trim() ? [raw.trim()] : []
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
  }
  return []
}

/** Tolerate a fenced or chatty reply; the contract asks for bare JSON. */
export function parseVerdict(
  raw: unknown,
  options: VerdictEvidenceOptions = {},
): ParsedVerdict | null {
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
    const evidenceItems = evidenceStringsOf(parsed.evidence)
    const evidence = evidenceItems.length > 0 ? evidenceItems.join('\n') : undefined
    const evidencePaths = extractEvidencePaths(evidenceItems)
    const base: ParsedVerdict = {
      ok: parsed.ok,
      missing,
      evidencePaths,
      ...(evidence !== undefined ? { evidence } : {}),
    }
    if (!parsed.ok) return base
    if (!evidence || !evidence.trim()) {
      return {
        ...base,
        ok: false,
        insufficientEvidence:
          '声称通过但未提供代码证据（evidence 需列出实际核对过的相对路径与行号）',
      }
    }
    if (options.pathExists) {
      if (evidencePaths.length === 0) {
        return {
          ...base,
          ok: false,
          insufficientEvidence: '声称通过但 evidence 里没有可核对的相对路径（格式 path:line）',
        }
      }
      if (!evidencePaths.some((path) => options.pathExists?.(path) === true)) {
        return {
          ...base,
          ok: false,
          insufficientEvidence: `声称通过但 evidence 列出的文件在工作区都不存在：${evidencePaths.join('、')}`,
        }
      }
    }
    return base
  } catch {
    return null
  }
}

/**
 * Turn one finished batch into per-feature records and a flat verdict.
 *
 * A feature whose reply could not be parsed is `no_verdict`, not a pass: the
 * whole point of this gate is that silence never counts as proof. A run that
 * timed out still parses whatever outputs made it out, so features that did
 * finish keep their verdict and only the rest are reported as unchecked.
 */
export function verdictOf(
  tree: DesignTree,
  run: { status: string; outputs?: Record<string, unknown>; error?: string },
  options: {
    features?: DesignNode[]
    carried?: Record<string, DesignVerifiedFeature>
    at?: string
    pathExists?: (relPath: string) => boolean
  } = {},
): DesignVerifierOutcome {
  const at = options.at ?? new Date().toISOString()
  const features = options.features ?? verifiableFeatures(tree)
  const records: Record<string, DesignVerifiedFeature> = { ...(options.carried ?? {}) }
  const outputs = run.outputs ?? {}
  const parseOptions = options.pathExists ? { pathExists: options.pathExists } : {}
  for (const feature of features) {
    const verdict = parseVerdict(outputs[feature.id], parseOptions)
    if (!verdict) {
      const message =
        run.status === 'completed'
          ? `「${feature.title}」的验证没有返回可解析结论`
          : `「${feature.title}」没有完成核对：验证工作流 ${run.status}${run.error ? `（${run.error}）` : ''}`
      records[feature.id] = {
        fingerprint: featureFingerprint(tree, feature.id),
        ok: false,
        checkedAt: at,
        issues: [{ nodeId: feature.id, code: 'no_verdict', message }],
      }
      continue
    }
    const issues: DesignIssue[] = []
    if (verdict.ok && verdict.missing.length === 0) {
      records[feature.id] = {
        fingerprint: featureFingerprint(tree, feature.id),
        ok: true,
        checkedAt: at,
      }
      continue
    }
    if (verdict.insufficientEvidence) {
      issues.push({
        nodeId: feature.id,
        code: 'insufficient_evidence',
        message: `「${feature.title}」${verdict.insufficientEvidence}`,
      })
    } else if (verdict.missing.length === 0) {
      issues.push({
        nodeId: feature.id,
        code: 'not_implemented',
        message: `「${feature.title}」未实现${verdict.evidence ? `：${verdict.evidence}` : ''}`,
      })
    }
    for (const missing of verdict.missing) {
      const targetId =
        missing.nodeId && tree.nodes.some((node) => node.id === missing.nodeId)
          ? missing.nodeId
          : feature.id
      const title = tree.nodes.find((node) => node.id === targetId)?.title ?? feature.title
      issues.push({
        nodeId: targetId,
        code: 'not_implemented',
        message: `「${title}」${missing.what ? `：${missing.what}` : '未按其 tag 实现'}`,
      })
    }
    records[feature.id] = {
      fingerprint: featureFingerprint(tree, feature.id),
      ok: issues.length === 0,
      checkedAt: at,
      issues,
    }
  }
  // Flat issues in tree order: the panel lists them as the tree does, and a
  // carried-forward feature contributes the issues that failed it last time.
  const issues: DesignIssue[] = []
  for (const feature of verifiableFeatures(tree)) {
    const record = records[feature.id]
    if (record?.issues?.length) issues.push(...record.issues)
  }
  // Features that returned a parseable verdict (ok or missing items); a
  // `no_verdict` record was not checked. Carried records were parsed by the
  // verify that produced them and count too.
  const checked = verifiableFeatures(tree).filter((feature) => {
    const record = records[feature.id]
    if (!record) return false
    return record.ok || !(record.issues ?? []).some((issue) => issue.code === 'no_verdict')
  }).length
  return {
    ok: features.every((feature) => records[feature.id]?.ok === true),
    checked,
    issues,
    ...(run.status !== 'completed'
      ? { error: `验证工作流 ${run.status}${run.error ? `：${run.error}` : ''}` }
      : {}),
    features: records,
  }
}

export interface WorkflowDesignVerifierOptions {
  /** Optional existence check against the workspace (pure tests omit it). */
  pathExists?: (relPath: string) => boolean
  /** Resolve the session's workspace root for evidence existence checks. */
  resolveRoot?: (sessionId: string) => string
}

export function createWorkflowDesignVerifier(
  port: () => DesignWorkflowPort | undefined,
  options: WorkflowDesignVerifierOptions = {},
): DesignVerifier {
  interface ActiveVerify {
    runs: DesignWorkflowPort
    runIds: Set<string>
    cancelled: boolean
    signalCancel: () => void
  }
  const active = new Map<string, ActiveVerify>()

  return {
    async cancel(runId) {
      const state = active.get(runId)
      if (!state) return (await port()?.cancel?.(runId)) ?? false
      state.cancelled = true
      state.signalCancel()
      let cancelled = false
      const cancelFn = state.runs.cancel
      if (cancelFn) {
        for (const id of [...state.runIds]) {
          try {
            const result = await cancelFn.call(state.runs, id)
            if (result !== false) cancelled = true
          } catch {
            // One failed cancel must not stop the remaining batches.
          }
        }
      }
      return cancelled
    },
    async start(tree, sessionId, scope?: DesignVerifierScope) {
      const runs = port()
      if (!runs) {
        return { ok: false, error: 'workflow 模块未开启（/modules 打开 workflow 后重试）' }
      }
      const features = scope?.features ?? verifiableFeatures(tree)
      if (features.length === 0) {
        return { ok: false, error: '执行树里没有需要验证的 feature 节点，无从验证' }
      }
      const carried = scope?.carried ?? {}
      const at = new Date().toISOString()
      const sessionPathExists = options.resolveRoot
        ? (relPath: string) => pathExistsInRoot(options.resolveRoot!(sessionId), relPath)
        : options.pathExists
      const pathOption = sessionPathExists ? { pathExists: sessionPathExists } : {}

      let signalCancel = (): void => {}
      const cancelSignal = new Promise<void>((resolve) => {
        signalCancel = resolve
      })
      const state: ActiveVerify = {
        runs,
        runIds: new Set(),
        cancelled: false,
        signalCancel,
      }
      const startBatch = (
        batch: DesignNode[],
      ): { runId: string; summary: ReturnType<DesignWorkflowPort['wait']> } | null => {
        if (state.cancelled) return null
        const { prompt } = buildVerificationPrompt(tree, batch)
        const run = runs.start({
          sessionId,
          prompt,
          label: `设计完整性验证 · ${tree.title}`,
          resources: RESOURCES,
        })
        state.runIds.add(run.id)
        active.set(run.id, state)
        return { runId: run.id, summary: runs.wait(run.id) }
      }
      type Summary = Awaited<ReturnType<DesignWorkflowPort['wait']>>
      const awaitSummary = async (summary: Promise<Summary>): Promise<Summary | null> => {
        const winner = await Promise.race([
          summary.then((value) => ({ kind: 'summary' as const, value })),
          cancelSignal.then(() => ({ kind: 'cancelled' as const })),
        ])
        return winner.kind === 'cancelled' ? null : winner.value
      }
      const cancelledOutcome = (): DesignVerifierOutcome => ({
        ok: false,
        checked: 0,
        issues: [],
        error: '完整性验证已被取消，没有结论',
      })

      const first = startBatch(features)
      if (!first) return { ok: false, error: '完整性验证未能启动' }
      const result = (async (): Promise<DesignVerifierOutcome> => {
        try {
          const summary = await awaitSummary(first.summary)
          if (!summary || state.cancelled) return cancelledOutcome()
          let outcome = verdictOf(tree, summary, { features, carried, at, ...pathOption })
          // One retry for replies we could not parse — but only when the run
          // itself finished. A timed-out batch would just time out again.
          if (summary.status === 'completed') {
            const retry = features.filter((feature) =>
              (outcome.features?.[feature.id]?.issues ?? []).some(
                (issue) => issue.code === 'no_verdict',
              ),
            )
            if (retry.length > 0) {
              if (state.cancelled) return cancelledOutcome()
              const second = startBatch(retry)
              if (!second) return cancelledOutcome()
              // Deliberately not reported as `verification.runId`: the panel
              // keeps streaming the first run's progress and this retry ends
              // right after.
              const again = await awaitSummary(second.summary)
              if (!again || state.cancelled) return cancelledOutcome()
              outcome = verdictOf(tree, again, {
                features: retry,
                carried: outcome.features ?? carried,
                at,
                ...pathOption,
              })
            }
          }
          return outcome
        } finally {
          for (const id of state.runIds) active.delete(id)
        }
      })()
      return { ok: true, runId: first.runId, result }
    },
  }
}

// kernelFeed 闭包对外的只读视图：拆到 api-*.ts 的方法通过它访问运行期状态。
import type { ContextSummaryPort } from '../agent/context-summary.js'
import type { createComposition } from '../agent/composition.js'
import type { RuntimeConfig } from '../agent/composition.js'
import type { CompactReport } from '../agent/context.js'
import type { LlmProvider } from '../agent/llm.js'
import type { AppConfig } from '../config/index.js'
import type { SessionConfig } from '../config/session-config.js'
import type { ModuleGroupSpec } from '../core/bootstrap.js'
import type { PresentRequestWire } from '../plugin/present-contract.js'
import type { Reasoning } from '../ui-state/model.js'
import type { AgentEvent, ContextStats } from './events.js'
import type { SessionState } from './session-state.js'
import type { Feed, RunOptions } from './types.js'
import type { ParallelCoordinator } from './parallel/coordinator.js'

export interface FeedCtx {
  /** 组装完成后的动作面：方法之间互调（run/session/cancel）。 */
  readonly api: Feed
  readonly cfg: AppConfig
  effort: Reasoning
  sessionConfig: (() => SessionConfig) | null
  readonly subs: Set<(e: AgentEvent) => void>
  readonly states: Map<string, SessionState>
  activeId: string | null
  /**
   * Which "open a conversation" intent is current.
   *
   * `session()` is async (it reads the file), so two opens can be in flight —
   * a `/resume` whose read is slow and a `/new`, or two `/resume <id>`s. Each
   * open bumps this at its START; after its await it checks the number again
   * and backs out if a newer intent has arrived. Without it the file that
   * happens to finish LAST wins, and a stale adoption moves `activeId` back to
   * a conversation the user already left — the next turn is then saved there.
   */
  adoptSeq: number
  readonly activeState: () => SessionState | null
  readonly stateForCall: (id?: string) => SessionState
  sessionSaveChain: Promise<unknown>
  readonly emit: (e: AgentEvent, forSession?: string | null, forRequest?: string) => void
  bootOrigin: { via: 'manager' | 'fallback'; reason: string }
  moduleGroups: ModuleGroupSpec[]
  readonly compactionEnabled: () => boolean
  readonly summaryPortFor: (state: SessionState) => ContextSummaryPort
  readonly summaryActive: (state: SessionState) => boolean
  readonly thresholdTokens: () => number
  readonly rawTokenCount: (state: SessionState) => number
  readonly statsSnapshot: (
    state: SessionState,
    over?: Partial<ContextStats>,
    pendingText?: string,
  ) => ContextStats
  readonly emitStats: (
    state: SessionState,
    over?: Partial<ContextStats>,
    forRequest?: string,
    pendingText?: string,
  ) => ContextStats
  readonly abortSummary: (state: SessionState) => void
  readonly stopRun: (state: SessionState) => void
  readonly startSummary: (state: SessionState, prompt: string) => void
  readonly consumeSummary: (state: SessionState, signal?: AbortSignal) => Promise<void>
  readonly compactBlocking: (
    state: SessionState,
    opts?: {
      prompt?: string
      force?: boolean
      signal?: AbortSignal
      forRequest?: string
      llm?: LlmProvider
    },
  ) => Promise<{
    compacted: boolean
    report: CompactReport | null
    reason: 'summary-ready' | 'fallback' | 'hard-limit' | 'manual' | 'nothing' | 'aborted'
  }>
  readonly setSessionTitle: (state: SessionState, title: string) => void
  readonly runtime: RuntimeConfig
  readonly kernel: ReturnType<typeof createComposition>
  readonly disposeNativeTools?: () => void
  readonly EMPTY_STATE: SessionState
  readonly llmForRun: (
    state: SessionState,
    opts: RunOptions,
  ) => { provider: LlmProvider; model: string; effort: Reasoning } | undefined
  readonly presentAssets: Map<string, { path: string; mime: string }>
  readonly presentAnswer: (answer: string, request: PresentRequestWire) => Record<string, unknown>
  readonly askPresent: (
    request: PresentRequestWire,
    signal: AbortSignal,
    sessionId?: string,
  ) => Promise<unknown>
  /** Present once the feed has built it; absent only during early boot. */
  readonly parallel?: ParallelCoordinator
}

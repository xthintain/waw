/**
 * design-tree service 内部共享上下文：把门面的串行队列、读路径与活跃运行
 * 追踪传给按职责拆出的 verify / execution 模块，避免它们各持一份状态。
 */
import type { DesignTree } from '@waw/shared-types'
import type {
  DesignChange,
  DesignRunProvider,
  DesignServiceResult,
  DesignVerifier,
} from './service.js'

export const now = () => new Date().toISOString()

export interface LiveDesignRun {
  id: string
  runId: string
  promise: Promise<void>
}

export interface DesignServiceContext {
  workspaceRoot: string
  /** Session-bound workspace root for code checks (falls back to workspaceRoot). */
  resolveRoot: (sessionId?: string) => string
  onChange?: DesignChange
  verifier?: DesignVerifier
  runProvider?: DesignRunProvider
  activeVerifications: Set<string>
  activeExecutions: Set<string>
  liveRuns: Map<string, LiveDesignRun>
  serialized: <T>(sessionId: string | undefined, run: () => Promise<T>) => Promise<T>
  lockedRead: (sessionId?: string) => Promise<DesignTree | null>
  commit: (tree: DesignTree, sessionId?: string) => Promise<DesignServiceResult>
}

// Feed 映射的纯类型：不依赖 store 联合，供 tui-feed-map / tui-run-sync 共用。
//
// 这些类型放在独立叶子模块，是为了让 `tui-run-sync` 拿上下文形状时不必经过
// `tui-feed-map` 的实现（P6 解环）。`tui-feed-map` 继续 re-export，旧导入路径不变。

export type PendingTool = { id: string; name: string; callId?: string }

export type TuiFeedCtx = {
  /** The session the user is looking at right now. */
  sessionId: string
  /** In-flight tools for the active session (tests and single-session callers). */
  pendingTools: PendingTool[]
  /**
   * Per-session in-flight tools. A run keeps emitting after the user switches
   * conversations; pairing run→done must happen inside the run's own session,
   * never against whatever session happens to be active.
   */
  pendingBySession?: Map<string, PendingTool[]>
  /**
   * Sessions that were mid-run when the event stream disconnected before a
   * `host_restarted` arrived (so `host-restart` can still reload their bodies
   * even after `onStatus(false)` cleared `runsBySession`).
   */
  takeDisconnectedRunSessions?: () => string[]
}

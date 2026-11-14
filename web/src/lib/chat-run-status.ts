// 一次对话 run 的状态栏数据形状。
//
// 放在 lib 而非组件里：store / hook / dispatch / 时钟工具都消费它，
// 组件只负责渲染。类型放组件会导致 stores/lib/hooks → components 的反向依赖。
export interface ChatRunStatus {
  usedTokens: number
  limitTokens: number
  thresholdTokens: number
  compressed: boolean
  /** 异步上下文压缩进行中 */
  compressing?: boolean
  /** 本轮对话正停在压缩上等它完成（压缩结束即自动继续） */
  blocking?: boolean
  /** 下次对话需等待压缩完成 */
  compressionPending?: boolean
  elapsedMs: number
  running: boolean
  gitBranch?: string
  gitRemote?: string
  remoteLabel?: string
  remoteStatus?: string
  workspaceName?: string
  primaryRoot?: string
  writableRoots?: string[]
}

// 工作区 / 目录浏览 / 远端目标契约。

import type { LlmReasoningEffort } from './agent-events.js'

export interface WorkspaceProject {
  id: string
  userId: string
  name: string
  /** Git / AGENTS.md / Plan / 默认 cwd */
  primaryRoot: string
  /** 额外可读写根（不含 primary） */
  extraRoots: string[]
  /** Project 默认远程目标；会话可覆盖 */
  remoteTargetId?: string
  archived?: boolean
  createdAt: string
  updatedAt: string
  sessionCount?: number
}

/** 目录浏览：新建/编辑工作区时选择绝对路径的只读目录列表 */
export interface BrowseDirectoryRequest {
  /** 绝对路径；空/缺省从根开始 */
  path?: string
}

export interface BrowseDirectoryEntry {
  /** 子目录绝对路径 */
  path: string
  /** 子目录名 */
  name: string
}

export interface BrowseDirectoryResult {
  /** 当前目录绝对路径 */
  path: string
  /** 父目录绝对路径（根目录为 null） */
  parent?: string | null
  /** 子目录列表（仅目录，不含文件） */
  directories: BrowseDirectoryEntry[]
  /** 是否存在/可访问 */
  ok: boolean
  error?: string
}

/** 在已存在父目录下创建一个单层工作区目录。 */
export interface CreateWorkspaceDirectoryRequest {
  /** 已存在的绝对父目录 */
  parentPath: string
  /** 单层文件夹名，不可包含路径分隔符 */
  name: string
}

export interface CreateWorkspaceDirectoryResult {
  /** 新建目录的绝对路径 */
  path: string
}

export interface CreateWorkspaceProjectRequest {
  name: string
  primaryRoot: string
  extraRoots?: string[]
  remoteTargetId?: string | null
}

export type UpdateWorkspaceProjectRequest = Partial<{
  name: string
  primaryRoot: string
  extraRoots: string[]
  remoteTargetId: string | null
  archived: boolean
}>

/** SSH 远程目标鉴权（不存私钥内容） */
export type RemoteTargetAuth =
  | { kind: 'privateKey'; privateKeyPath: string }
  | { kind: 'sshConfig'; sshConfigHost: string }
  /** 本机管道拉起 Go agent（开发/单测） */
  | { kind: 'local' }
  /** 预装 agent 经 WS 逆向连入（按 agentId 路由） */
  | { kind: 'agentWs'; agentId: string }

export interface RemoteTarget {
  id: string
  name: string
  /** 直连时使用；sshConfig 模式下可省略 */
  host?: string
  port?: number
  user?: string
  auth: RemoteTargetAuth
  remoteWorkspaceRoot: string
  createdAt: string
  updatedAt: string
}

export interface CreateRemoteTargetRequest {
  name: string
  host?: string
  port?: number
  user?: string
  auth: RemoteTargetAuth
  remoteWorkspaceRoot: string
}

export type UpdateRemoteTargetRequest = Partial<CreateRemoteTargetRequest>

export interface RemoteTargetTestResult {
  ok: boolean
  latencyMs: number
  message: string
  remoteHostname?: string
}

export type RemoteConnectionStatus = 'disconnected' | 'connecting' | 'online' | 'error'

/** sync / 对话页展示用会话运行时元数据 */
export interface SessionRuntimeMeta {
  activeModelId?: string
  reasoningEffort?: LlmReasoningEffort
  defaultReasoningEffort?: LlmReasoningEffort
  supportedReasoningEfforts?: LlmReasoningEffort[]
  gitBranch?: string
  gitRemote?: string
  remoteTargetId?: string
  remoteLabel?: string
  remoteWorkspaceRoot?: string
  remoteStatus?: RemoteConnectionStatus
  /** 多工作区：当前会话所属 Project */
  workspaceId?: string
  workspaceName?: string
  primaryRoot?: string
  writableRoots?: string[]
  /** 当前会话上下文用量（sync 时按 memory 估算，run 中由 context_stats 刷新） */
  usedTokens?: number
  limitTokens?: number
  thresholdTokens?: number
  compressed?: boolean
  /** 异步上下文压缩进行中 */
  compressing?: boolean
}

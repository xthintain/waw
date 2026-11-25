/**
 * Where a workspace-scoped tool runs when the conversation is bound to a remote
 * machine.
 *
 * One table, one router. The remote agent is a small Go binary with a fixed RPC
 * surface; what the model may CALL is decided here, from each tool's declared
 * `scope`. A workspace tool with no adapter is refused — never executed locally
 * against a path that only exists on the other host, which is the failure the
 * old hardcoded name set produced silently.
 *
 * The transport (SSH pipe, jobs, capability handshake) belongs to the desktop
 * shell's bridge plugin: it installs a `RemoteToolProvider` into the singleton
 * below at load time. The kernel therefore knows what is supported without
 * knowing how it is reached, and a plugin that is missing leaves every
 * workspace tool unavailable instead of pretending.
 */
import type { CallToolResult, ToolContext } from '../types.js'
import { getRemoteWorkspace, type RemoteWorkspace } from '../session-workspace.js'
import { remoteAdapters } from './adapters.js'

export interface RemoteExecResult {
  stdout: string
  stderr: string
  exitCode: number
}

export interface RemoteStat {
  path: string
  size: number
  isDir: boolean
  mode: string
  modTime: string
}

export interface RemoteDirEntry {
  name: string
  isDir: boolean
  size?: number
  modTime?: string
}

/**
 * How many lines a file has ON the remote host.
 *
 * A `reason` is not an error to report to the model: it is what the edit ledger
 * needs to know. `missing` mirrors a write that never created its redirect
 * target, `not-file` a target that is a directory or device, and the other two
 * are "this host could not measure it" — the ledger records those as unknown
 * rather than inventing a number.
 */
export type RemoteLineCount =
  { lines: number } | { reason: 'missing' | 'not-file' | 'too-large' | 'error' }

export type RemoteJobState = 'running' | 'done' | 'failed' | 'killed'

export interface RemoteJobStatus {
  jobId: string
  state: RemoteJobState
  exitCode: number
  pid?: number
  startedAt?: string
  endedAt?: string
}

export interface RemoteJobChunk {
  stdout: string
  stderr: string
  outNext: number
  errNext: number
  state: RemoteJobState
  exitCode: number
}

/** The primitives every remote adapter is written against, bound to one workspace. */
/**
 * Which shell a remote command was written for.
 *
 * `auto` is the host default (PowerShell on Windows, bash/sh on POSIX);
 * `gitbash`/`posix` name the POSIX shell (Git Bash on Windows); `powershell`
 * names PowerShell. A Windows remote may offer both, and the model picks per
 * command instead of the host guessing from syntax.
 */
export type RemoteShellChoice = 'auto' | 'powershell' | 'gitbash' | 'posix'

export interface RemotePrimitives {
  /**
   * Shells the host reported in `ping`, awaiting the first connection when a
   * run starts before the bind's warm finished. Optional so an older transport
   * keeps working (the caller then degrades instead of guessing).
   */
  shellCapabilities?(): Promise<import('./capabilities.js').RemoteCapabilities | null>
  exec(
    command: string,
    opts: { cwd?: string; timeoutMs?: number; signal?: AbortSignal; shell?: RemoteShellChoice },
  ): Promise<RemoteExecResult>
  readFile(path: string, opts?: { signal?: AbortSignal }): Promise<string>
  writeFile(
    path: string,
    content: string,
    opts?: { mkdir?: boolean; signal?: AbortSignal },
  ): Promise<{ path?: string; bytes?: number }>
  stat(path: string, opts?: { signal?: AbortSignal }): Promise<RemoteStat>
  listDir(
    path: string,
    opts?: { signal?: AbortSignal },
  ): Promise<{ path: string; entries: RemoteDirEntry[] }>
  startJob(
    command: string,
    opts: { cwd: string; shell?: RemoteShellChoice },
  ): Promise<{ jobId: string; pid?: number }>
  jobOutput(
    jobId: string,
    offsets: { out: number; err: number },
    maxBytes?: number,
  ): Promise<RemoteJobChunk>
  jobKill(jobId: string): Promise<void>
  /**
   * Line count of one file on the host, for the run's edit ledger.
   *
   * Optional ON PURPOSE: a transport installed before this method existed must
   * leave those rows "unknown" (the truth) instead of failing every write's
   * ledger update. The ledger already knows how to say unknown.
   */
  lineCount?(path: string, opts?: { signal?: AbortSignal }): Promise<RemoteLineCount>
}

/** The transport a desktop shell installs: one binding per workspace. */
export interface RemoteToolProvider {
  bind(ws: RemoteWorkspace): RemotePrimitives
  /**
   * Tools the transport implements itself because they need a host-side
   * bootstrap (`code::map` uploads the local codemap binary first).
   */
  extras?: {
    names: readonly string[]
    call(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<CallToolResult>
  }
}

/**
 * Tools that are workspace-scoped but run through their OWN handler.
 *
 * `shell::exec` must keep the shell policy and the HITL approval in the path,
 * and `cmd::task` delegates to it — intercepting either at the router would
 * bypass the checks the local path performs. Their handlers ask the provider
 * directly (see `shell-exec.ts`).
 */
export const COMPOSED_REMOTE_TOOLS: ReadonlySet<string> = new Set(['shell::exec', 'cmd::task'])

export class RemoteToolRouting {
  private provider: RemoteToolProvider | null = null

  install(provider: RemoteToolProvider | null): () => void {
    this.provider = provider
    return () => {
      if (this.provider === provider) this.provider = null
    }
  }

  current(): RemoteToolProvider | null {
    return this.provider
  }

  /** Can this tool actually run on the remote host right now? */
  supports(name: string): boolean {
    if (!this.provider) return false
    if (COMPOSED_REMOTE_TOOLS.has(name)) return true
    if (remoteAdapters[name]) return true
    return this.provider.extras?.names.includes(name) === true
  }

  /** Does the router itself handle this name (as opposed to the tool's handler)? */
  intercepts(name: string): boolean {
    return Boolean(remoteAdapters[name]) || this.provider?.extras?.names.includes(name) === true
  }

  /** The primitives for one conversation's workspace, or null when unbound. */
  workspacePort(sessionId?: string | null): RemotePrimitives | null {
    const provider = this.provider
    const ws = getRemoteWorkspace(sessionId)
    if (!provider || !ws) return null
    return provider.bind(ws)
  }

  async call(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<CallToolResult> {
    const provider = this.provider
    if (!provider) return unavailable(name, '桌面桥接插件没有安装远端传输（remote-bridge）')
    const ws = getRemoteWorkspace(ctx.sessionId)
    if (!ws) return unavailable(name, '当前会话没有绑定远程工作区')
    const adapter = remoteAdapters[name]
    if (adapter) return adapter(provider.bind(ws), ws, args, ctx)
    const extra = provider.extras
    if (extra?.names.includes(name)) return extra.call(name, args, ctx)
    return unavailable(name, '该工具没有远端实现')
  }
}

export const remoteToolRouting = new RemoteToolRouting()

function unavailable(name: string, why: string): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: `「${name}」不能在远端执行：${why}。请改用远端可用的 shell::exec / fs::* 完成同样的工作，不要改用本机目录。`,
      },
    ],
    isError: true,
  }
}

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
import type {
  RemoteDirEntry,
  RemoteExecResult,
  RemoteJobChunk,
  RemoteJobState,
  RemoteJobStatus,
  RemoteLineCount,
  RemotePrimitives,
  RemoteShellChoice,
  RemoteStat,
} from './types.js'

export type {
  RemoteDirEntry,
  RemoteExecResult,
  RemoteJobChunk,
  RemoteJobState,
  RemoteJobStatus,
  RemoteLineCount,
  RemotePrimitives,
  RemoteShellChoice,
  RemoteStat,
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

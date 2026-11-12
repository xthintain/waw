// Shell 族共用执行：本机 runShell 与远端 remote.exec 同一出口，供 shell_exec / register_tool 复用。
import { runShell, type RunShellResult } from '@desktop/shared/run-shell'
import { layerLogger } from '@desktop/shared/logger'
import type { SshRemoteService } from '@desktop/remote/ssh-remote.service'
import type { ToolContext } from '@desktop/shared/tools/tool-registry'

const log = layerLogger('run-command-in-context', 'tool', 'basic')

export type CommandExecResult = RunShellResult & {
  cwd?: string
  remoteTargetId?: string
}

/** 根据代理设置拼出 shell 子进程环境变量；url 为空则返回空对象。 */
export function buildProxyEnv(proxy?: { url?: string; noProxy?: string }): Record<string, string> {
  const url = proxy?.url?.trim()
  if (!url) return {}
  const noProxy = proxy?.noProxy?.trim() || 'localhost,127.0.0.1,::1'
  return {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    http_proxy: url,
    https_proxy: url,
    ALL_PROXY: url,
    all_proxy: url,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  }
}

export async function runCommandInToolContext(opts: {
  command: string
  cwd: string
  timeoutMs?: number
  ctx: ToolContext
  remote?: SshRemoteService
  /** 附加环境变量（如代理 HTTP_PROXY/HTTPS_PROXY 等）；已设置时覆盖子进程同名环境 */
  env?: Record<string, string>
}): Promise<CommandExecResult> {
  const { command, cwd, timeoutMs, ctx, remote } = opts
  const start = Date.now()
  log.debug(
    { cwd, remoteTargetId: ctx.remoteTargetId, event: 'shell.run.start' },
    'run command in context start',
  )

  let result: CommandExecResult
  if (ctx.remoteTargetId && remote) {
    const res = await remote.exec(ctx.remoteTargetId, command, {
      cwd,
      timeoutMs,
      signal: ctx.signal,
    })
    result = {
      stdout: res.stdout,
      stderr: res.stderr,
      exitCode: res.exitCode,
      timedOut: false,
      truncated: false,
      cwd,
      remoteTargetId: ctx.remoteTargetId,
    }
  } else {
    const res = await runShell({
      command,
      cwd,
      timeoutMs,
      signal: ctx.signal,
      cgroupPath: ctx.cgroupPath,
      systemdSlice: ctx.systemdSlice,
      env: opts.env,
    })
    result = { ...res, cwd }
  }
  log.debug(
    { cwd, exitCode: result.exitCode, ms: Date.now() - start, event: 'shell.run.done' },
    'run command in context done',
  )
  return result
}

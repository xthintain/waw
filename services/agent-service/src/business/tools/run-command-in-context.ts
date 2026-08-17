// Shell 族共用执行：本机 runShell 与远端 remote.exec 同一出口，供 shell_exec / register_tool 复用。
import { runShell, type RunShellResult } from '../../shared/run-shell'
import type { SshRemoteService } from '../remote/ssh-remote.service'
import type { ToolContext } from './tool-registry'

export type CommandExecResult = RunShellResult & {
  cwd?: string
  remoteTargetId?: string
}

export async function runCommandInToolContext(opts: {
  command: string
  cwd: string
  timeoutMs?: number
  ctx: ToolContext
  remote?: SshRemoteService
}): Promise<CommandExecResult> {
  const { command, cwd, timeoutMs, ctx, remote } = opts
  if (ctx.remoteTargetId && remote) {
    const result = await remote.exec(ctx.remoteTargetId, command, {
      cwd,
      timeoutMs,
      signal: ctx.signal,
    })
    return {
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exitCode,
      timedOut: false,
      truncated: false,
      cwd,
      remoteTargetId: ctx.remoteTargetId,
    }
  }
  const result = await runShell({
    command,
    cwd,
    timeoutMs,
    signal: ctx.signal,
    cgroupPath: ctx.cgroupPath,
    systemdSlice: ctx.systemdSlice,
  })
  return { ...result, cwd }
}

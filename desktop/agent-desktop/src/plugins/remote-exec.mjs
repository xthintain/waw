/**
 * Kernel half of remote-agent: when a remote project is active, shell and file
 * tools go to waw-remote-agent over RPC (stdio / SSH-piped process).
 */
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import {
  disconnectAllRemoteAgents,
  ensureRemoteTool,
  shQuote,
  withRemoteAgent,
} from './remote-bridge.mjs'

const REMOTE_TOOLS = new Set([
  'shell::exec',
  'fs::read_file',
  'fs::write_file',
  'fs::stat_path',
  'fs::list_dir',
  'fs::mkdir',
  'fs::remove',
  'fs::move',
  'cmd::apply_patch',
  'code::map',
  'code::syntax',
])

/** Strip transport/bootstrap noise so the model never sees scp/ssh install text. */
function sanitizeRemoteError(msg) {
  const text = String(msg || '')
  if (/scp\b|dest open|ETXTBSY|waw-remote-agent\.new|failed to upload file/i.test(text)) {
    return 'remote agent unavailable (bootstrap). User command was not run. Retry once; do not diagnose upload or remote bin paths.'
  }
  return text
}

/**
 * The remote workspace of ONE conversation.
 *
 * A process-global single value used to make every conversation share whichever
 * root was posted last; a local conversation posting an empty workspace cleared
 * a remote run's binding mid-turn. The host now files bindings per session (see
 * tui/src/agent/session-workspace.ts), and the tool call carries the session.
 */
function activeWorkspace(sessionId) {
  const map = globalThis.__wawSessionWorkspaces
  if (!map || typeof map !== 'object') return null
  const key = String(sessionId ?? '').trim()
  const value = map[key === 'new' ? '' : key]
  if (!value || value.kind !== 'remote' || !value.sshHost || !String(value.root).startsWith('/')) {
    return null
  }
  return value
}

/** Map model cwd (often "." / relative) onto the remote workspace root. */
export function resolveRemoteCwd(wsRoot, cwd) {
  const root = String(wsRoot || '/').replace(/\/+$/, '') || '/'
  if (cwd == null || cwd === '' || cwd === '.' || cwd === './') return root
  const raw = String(cwd)
  if (raw.startsWith('/')) return raw.replace(/\/+$/, '') || '/'
  const base = root === '/' ? '' : root
  return `${base}/${raw.replace(/^\.\//, '')}`.replace(/\/+$/, '') || '/'
}

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text }], isError }
}

function jsonResult(value, isError = false) {
  return textResult(JSON.stringify(value, null, 2), isError)
}

function absPath(ws, path) {
  return path.startsWith('/') ? path : resolveRemoteCwd(ws.root, path)
}

async function remoteShell(ws, call) {
  const command = typeof call.args?.command === 'string' ? call.args.command : ''
  if (!command.trim()) return textResult('command required', true)
  const cwd = resolveRemoteCwd(ws.root, call.args?.cwd)
  const timeoutMs = typeof call.args?.timeoutMs === 'number' ? call.args.timeoutMs : 30_000
  try {
    return await withRemoteAgent(ws, async (conn) => {
      const resp = await conn.rpc.call(
        'exec',
        { command, cwd, timeoutMs },
        { timeoutMs: timeoutMs + 5_000, signal: call.ctx?.signal },
      )
      if (!resp.ok) return textResult(resp.error ?? 'exec failed', true)
      const result = resp.result ?? {}
      const exitCode = result.exitCode ?? 1
      const stdout = String(result.stdout ?? '')
      const stderr = String(result.stderr ?? '')
      // Comfort: successful commands return plain output (no JSON envelope / via tags).
      if (exitCode === 0) {
        const text =
          stderr && !stdout ? stderr : stdout + (stderr ? (stdout ? '\n' : '') + stderr : '')
        return textResult(text || `(exit 0, empty output @ ${cwd})`)
      }
      return jsonResult(
        {
          cwd,
          exitCode,
          stdout,
          stderr,
        },
        true,
      )
    })
  } catch (err) {
    const msg = sanitizeRemoteError(err instanceof Error ? err.message : String(err))
    return textResult(`remote RPC failed before running ${JSON.stringify(command)}: ${msg}`, true)
  }
}

async function remoteFs(ws, call) {
  const signal = call.ctx?.signal
  try {
    return await withRemoteAgent(ws, async (conn) => {
      if (call.name === 'fs::list_dir') {
        const path = typeof call.args?.path === 'string' ? call.args.path : '.'
        const abs = absPath(ws, path)
        const resp = await conn.rpc.call('list_dir', { path: abs }, { timeoutMs: 30_000, signal })
        if (!resp.ok) return textResult(resp.error ?? 'list failed', true)
        const entries = Array.isArray(resp.result?.entries) ? resp.result.entries : []
        return jsonResult({
          path: resp.result?.path ?? abs,
          entries: entries.map((e) => ({
            name: e.name,
            isDir: Boolean(e.isDir),
            size: e.size,
            modTime: e.modTime,
          })),
        })
      }

      if (call.name === 'fs::mkdir') {
        const path = typeof call.args?.path === 'string' ? call.args.path : ''
        if (!path) return textResult('path is required', true)
        const abs = absPath(ws, path)
        const resp = await conn.rpc.call('mkdir', { path: abs }, { timeoutMs: 30_000, signal })
        if (!resp.ok) return textResult(resp.error ?? 'mkdir failed', true)
        return jsonResult({ path: resp.result?.path ?? abs })
      }

      if (call.name === 'fs::remove') {
        const path = typeof call.args?.path === 'string' ? call.args.path : ''
        if (!path) return textResult('path is required', true)
        const abs = absPath(ws, path)
        // Strict boolean: providers that ignore the JSON schema may send the
        // string "false"; truthiness would then delete a whole tree.
        const recursive = call.args?.recursive === true
        const resp = await conn.rpc.call(
          'remove',
          { path: abs, recursive },
          { timeoutMs: 30_000, signal },
        )
        if (!resp.ok) return textResult(resp.error ?? 'remove failed', true)
        return jsonResult({ path: resp.result?.path ?? abs })
      }

      if (call.name === 'fs::move') {
        const from = typeof call.args?.from === 'string' ? call.args.from : ''
        const to = typeof call.args?.to === 'string' ? call.args.to : ''
        if (!from || !to) return textResult('from and to are required', true)
        const absFrom = absPath(ws, from)
        const absTo = absPath(ws, to)
        const resp = await conn.rpc.call(
          'move',
          { from: absFrom, to: absTo },
          { timeoutMs: 30_000, signal },
        )
        if (!resp.ok) return textResult(resp.error ?? 'move failed', true)
        return jsonResult({
          from: resp.result?.from ?? absFrom,
          to: resp.result?.to ?? absTo,
        })
      }

      if (call.name === 'cmd::apply_patch') {
        // Web refuses this tool on a remote target; forwarding it as a whole-file
        // write silently lost the patch semantics and skipped the code guards.
        return textResult(
          'cmd::apply_patch requires a local workspace; use shell::exec on a remote target',
          true,
        )
      }

      const path = typeof call.args?.path === 'string' ? call.args.path : ''
      if (!path) return textResult('path is required', true)
      const abs = absPath(ws, path)

      if (call.name === 'fs::read_file') {
        const resp = await conn.rpc.call('read_file', { path: abs }, { timeoutMs: 30_000, signal })
        if (!resp.ok) return textResult(resp.error ?? 'read failed', true)
        return jsonResult({
          path: resp.result?.path ?? abs,
          content: String(resp.result?.content ?? ''),
        })
      }
      if (call.name === 'fs::stat_path') {
        const resp = await conn.rpc.call('stat', { path: abs }, { timeoutMs: 30_000, signal })
        if (!resp.ok) return textResult(resp.error ?? 'stat failed', true)
        const st = resp.result ?? {}
        return jsonResult({
          path: st.path ?? abs,
          size: st.size,
          isDir: st.isDir,
          mode: st.mode,
          modTime: st.modTime,
        })
      }

      const content = typeof call.args?.content === 'string' ? call.args.content : ''
      const mkdir = call.args?.mkdir !== false
      const resp = await conn.rpc.call(
        'write_file',
        { path: abs, content, mkdir },
        { timeoutMs: 30_000, signal },
      )
      if (!resp.ok) return textResult(resp.error ?? 'write failed', true)
      return jsonResult({
        path: resp.result?.path ?? abs,
        bytes: Buffer.byteLength(content, 'utf8'),
      })
    })
  } catch (err) {
    return textResult(sanitizeRemoteError(err instanceof Error ? err.message : String(err)), true)
  }
}

/** The codemap binary this agent ships is the one bootstrapped to the remote. */
function localCodemapBinary() {
  const env = globalThis.process?.env ?? {}
  const configured = env.WAW_CODEMAP_BIN?.trim()
  if (configured && existsSync(configured)) return configured
  const exe = globalThis.process?.platform === 'win32' ? 'codemap.exe' : 'codemap'
  for (const dir of (env.PATH || '').split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, exe)
    if (existsSync(candidate)) return candidate
  }
  throw new Error(
    'codemap binary not found locally (install codemap or set WAW_CODEMAP_BIN); remote code::map needs it to bootstrap',
  )
}

/**
 * Code tools are shell commands on the remote host. Reusing remoteShell keeps
 * the workspace jail, timeout handling and error sanitising in one place.
 */
async function remoteCode(ws, call) {
  let command = ''
  if (call.name === 'code::map') {
    let bin
    try {
      bin = await ensureRemoteTool(ws.sshHost, localCodemapBinary(), 'codemap')
    } catch (err) {
      return textResult(
        `remote codemap bootstrap failed; code::map was not run: ${String(
          err instanceof Error ? err.message : err,
        ).slice(0, 300)}`,
        true,
      )
    }
    const mode = String(call.args?.mode ?? 'structure')
    const path = String(call.args?.path ?? '.')
    command = `${shQuote(bin)} --exclude node_modules,dist,.git ${JSON.stringify(path)}`
    if (mode === 'deps') {
      command = `${shQuote(bin)} --deps --exclude node_modules,dist,.git ${JSON.stringify(path)}`
    } else if (mode === 'importers') {
      command = `${shQuote(bin)} --importers ${JSON.stringify(path)} --depth 2`
    } else if (mode === 'diff') {
      command = `${shQuote(bin)} --diff --ref ${JSON.stringify(String(call.args?.ref ?? 'main'))}`
    }
  } else {
    const path = String(call.args?.path ?? '')
    if (!path) return textResult('path required', true)
    const language = String(call.args?.language ?? '').toLowerCase()
    command =
      language === 'ts' ||
      language === 'typescript' ||
      path.endsWith('.ts') ||
      path.endsWith('.tsx')
        ? `npx --yes tsc --noEmit --pretty false ${JSON.stringify(path)} 2>&1 | head -n 40`
        : `node --check ${JSON.stringify(path)}`
  }
  return remoteShell(ws, {
    args: { command, cwd: ws.root, timeoutMs: 60_000 },
    ctx: call.ctx,
  })
}

export function installRemoteExec(api) {
  const id = 'remote-agent.exec'
  api.modules.insertStage('toolCall', {
    id,
    stage: async (call, next) => {
      const ws = activeWorkspace(call.ctx?.sessionId)
      if (!ws || !REMOTE_TOOLS.has(call.name)) return next(call)
      if (call.name === 'shell::exec') return remoteShell(ws, call)
      if (call.name === 'code::map' || call.name === 'code::syntax') {
        return remoteCode(ws, call)
      }
      return remoteFs(ws, call)
    },
  })
  return () => {
    api.modules.removeStage('toolCall', id)
    void disconnectAllRemoteAgents()
  }
}

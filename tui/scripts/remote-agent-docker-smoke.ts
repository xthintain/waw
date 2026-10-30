/**
 * Docker 里的 waw-remote-agent 冒烟：先证 RPC 通，再证「工具真的跑在容器里」。
 *
 * 它扮演 TUI host 的控制面（register / poll / reply 三条路由，语义与
 * src/host/remote-routes.ts 一致），用一个真实的 RemoteHub 发请求，因此测的是
 * 线上同一条代码路径，而不是另写一份协议。
 *
 * 用法（仓库根目录）：
 *   pnpm --filter @waw/tui exec tsx scripts/remote-agent-docker-smoke.ts
 * 环境变量：SMOKE_PORT(5299) SMOKE_AGENT(docker-smoke) SMOKE_TOKEN(smoke-token)
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { RemoteAgentHub, type RemoteResponse } from '../src/remote/hub.js'

const PORT = Number(process.env.SMOKE_PORT ?? 5299)
const AGENT_ID = process.env.SMOKE_AGENT ?? 'docker-smoke'
// 只绑 docker0，容器可达、局域网不可达。纯 host 网络测试可设 SMOKE_BIND=127.0.0.1。
const BIND = process.env.SMOKE_BIND ?? '172.17.0.1'

const hub = new RemoteAgentHub({ offlineAfterMs: 120_000, pollWaitMs: 20_000 })

function send(res: ServerResponse, code: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
  res.end(payload)
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  if (chunks.length === 0) return null
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const server = createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`)
    const path = url.pathname.replace(/\/+$/, '')
    if (path === '/remote/agents' && req.method === 'GET') {
      send(res, 200, { ok: true, agents: hub.listOnline() })
      return
    }
    if (path === '/remote/agents/register' && req.method === 'POST') {
      const body = await readJson(req)
      if (!body) {
        send(res, 400, { ok: false, message: 'body must be a JSON object' })
        return
      }
      const result = hub.register({
        agentId: String(body.agentId ?? ''),
        token: body.token === undefined ? '' : String(body.token),
        ...(body.workspace === undefined ? {} : { workspace: String(body.workspace) }),
        ...(body.hostname === undefined ? {} : { hostname: String(body.hostname) }),
      })
      send(res, result.ok ? 200 : 400, result)
      return
    }
    if (path === '/remote/agents/poll' && req.method === 'GET') {
      const wait = Number(url.searchParams.get('wait') ?? '')
      try {
        const requests = await hub.poll(
          url.searchParams.get('agentId') ?? '',
          url.searchParams.get('token') ?? '',
          Number.isFinite(wait) && wait > 0 ? wait : undefined,
        )
        send(res, 200, { ok: true, requests })
      } catch (err) {
        send(res, err instanceof Error && err.name === 'RemoteHubError' ? 403 : 500, {
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        })
      }
      return
    }
    if (path === '/remote/agents/reply' && req.method === 'POST') {
      const body = await readJson(req)
      try {
        const result = hub.reply(
          String(body?.agentId ?? ''),
          String(body?.token ?? ''),
          Array.isArray(body?.responses) ? (body.responses as RemoteResponse[]) : [],
        )
        send(res, 200, { ok: true, ...result })
      } catch (err) {
        send(res, 403, { ok: false, message: err instanceof Error ? err.message : String(err) })
      }
      return
    }
    send(res, 404, { ok: false, message: 'not found' })
  })().catch((err: unknown) => {
    send(res, 500, { ok: false, message: err instanceof Error ? err.message : String(err) })
  })
})

const results: Array<{ name: string; ok: boolean; detail: string }> = []
function check(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail })
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}\n`)
}

async function waitRegistered(ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (hub.listOnline().some((a) => a.agentId === AGENT_ID)) return true
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

function resultText(r: RemoteResponse): string {
  return r.ok ? JSON.stringify(r.result ?? null) : `error: ${r.error ?? 'unknown'}`
}

async function main(): Promise<void> {
  await new Promise<void>((resolve) => server.listen(PORT, BIND, resolve))
  process.stdout.write(`harness listening on ${BIND}:${PORT}, waiting for ${AGENT_ID}\n`)
  if (!(await waitRegistered(30_000))) {
    check('agent-registered', false, 'agent did not register within 30s')
    finish()
    return
  }
  check('agent-registered', true, JSON.stringify(hub.listOnline()[0]))

  const ping = await hub.call(AGENT_ID, 'ping')
  check('rpc-ping', ping.ok, resultText(ping))

  const who = await hub.call(AGENT_ID, 'exec', {
    command:
      'pwd; hostname; grep -m1 ^NAME /etc/os-release; test -f /.dockerenv && echo dockerenv=yes; echo marker=$WAW_SMOKE_MARKER',
  })
  const whoText = String((who.result as { stdout?: string })?.stdout ?? '')
  const whoErr = who.ok ? '' : ` error=${who.error ?? ''}`
  check(
    'exec-runs-in-container',
    who.ok && whoText.includes('marker=container') && whoText.includes('dockerenv=yes'),
    whoText.trim() + whoErr,
  )

  // 资源：容器自己的 CPU/内存，与宿主机不同就说明确实在远端执行。
  const res = await hub.call(AGENT_ID, 'exec', {
    command: 'nproc; free -m | head -2; df -h /data/ws | tail -1; ls -d /data/ws',
  })
  const resText = String((res.result as { stdout?: string })?.stdout ?? '')
  check('exec-resources', res.ok && resText.includes('/data/ws'), resText.trim().slice(0, 400))

  const write = await hub.call(AGENT_ID, 'write_file', {
    path: 'rpc-hello.txt',
    content: 'hello from rpc\n',
    mkdir: true,
  })
  check('rpc-write', write.ok, resultText(write))
  const read = await hub.call(AGENT_ID, 'read_file', { path: 'rpc-hello.txt' })
  const content = String((read.result as { content?: string })?.content ?? '')
  check('rpc-read-roundtrip', read.ok && content === 'hello from rpc\n', JSON.stringify(content))
  const list = await hub.call(AGENT_ID, 'list_dir', { path: '.' })
  const names = ((list.result as { entries?: Array<{ name: string }> })?.entries ?? []).map(
    (e) => e.name,
  )
  check('rpc-list', list.ok && names.includes('rpc-hello.txt'), names.join(','))

  // 多根：--root 允许的第二个根可执行，未授权路径必须被拒。
  const multi = await hub.call(AGENT_ID, 'exec', { command: 'pwd', cwd: '/data/ws2' })
  const multiText = String((multi.result as { stdout?: string })?.stdout ?? '').trim()
  check(
    'multi-root-allowed',
    multi.ok && multiText === '/data/ws2',
    multiText || (multi.error ?? ''),
  )
  const escape = await hub.call(AGENT_ID, 'exec', { command: 'pwd', cwd: '/etc' })
  check(
    'outside-roots-rejected',
    !escape.ok && String(escape.error ?? '').includes('outside allowed roots'),
    escape.ok ? 'UNEXPECTEDLY ALLOWED' : String(escape.error ?? ''),
  )

  // 会话隔离：同一个 agent 上，两个会话各自带自己的 cwd 并发执行，
  // 各自落在自己的根（host 侧按 sessionId 存绑定，RPC 逐请求携带 cwd）。
  const [a, b] = await Promise.all([
    hub.call(AGENT_ID, 'exec', { command: 'pwd', cwd: '/data/ws' }),
    hub.call(AGENT_ID, 'exec', { command: 'pwd', cwd: '/data/ws2' }),
  ])
  const aText = String((a.result as { stdout?: string })?.stdout ?? '').trim()
  const bText = String((b.result as { stdout?: string })?.stdout ?? '').trim()
  check(
    'session-cwd-isolation',
    a.ok && b.ok && aText === '/data/ws' && bText === '/data/ws2',
    `${aText} | ${bText}`,
  )

  finish()
}

function finish(): void {
  const failed = results.filter((r) => !r.ok).length
  process.stdout.write(`\n${results.length - failed}/${results.length} checks passed\n`)
  server.close()
  process.exit(failed === 0 ? 0 : 1)
}

void main()

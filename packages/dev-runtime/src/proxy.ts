import http from 'node:http'
import httpProxy from 'http-proxy'

export interface EntryProxy {
  server: http.Server
  close: () => Promise<void>
}

/**
 * 入口反代监听地址：默认仅回环 127.0.0.1，避免把 Vite dev server 的
 * 工作区文件读取面暴露到局域网；只有显式配置 WAW_DEV_BIND / HOST 才放宽。
 */
export function resolveEntryProxyHost(env: NodeJS.ProcessEnv = process.env): string {
  return env.WAW_DEV_BIND?.trim() || env.HOST?.trim() || '127.0.0.1'
}

/**
 * 单入口反代：
 * - /api → gateway
 * - /agent → agent（含 WS）
 * - 其余 → Vite
 */
export function startEntryProxy(input: {
  entryPort: number
  gatewayPort: number
  agentPort: number
  webPort: number
  /** 覆盖监听地址；缺省按 resolveEntryProxyHost（默认 127.0.0.1）。 */
  bindHost?: string
  /** listen 失败（如 EADDRINUSE）时回调；调用方负责清理已拉起的子进程。 */
  onError?: (err: NodeJS.ErrnoException) => void
}): EntryProxy {
  const proxy = httpProxy.createProxyServer({
    xfwd: true,
    ws: true,
  })

  proxy.on('error', (err, _req, res) => {
    const msg = err instanceof Error ? err.message : String(err)
    if (res && 'writeHead' in res && typeof res.writeHead === 'function' && !res.headersSent) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(`Bad gateway: ${msg}`)
    }
  })

  const gatewayTarget = `http://127.0.0.1:${input.gatewayPort}`
  const agentTarget = `http://127.0.0.1:${input.agentPort}`
  const webTarget = `http://127.0.0.1:${input.webPort}`

  const server = http.createServer((req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/api') || url.startsWith('/health')) {
      proxy.web(req, res, { target: gatewayTarget })
      return
    }
    if (url.startsWith('/agent')) {
      proxy.web(req, res, { target: agentTarget })
      return
    }
    proxy.web(req, res, { target: webTarget })
  })

  server.on('upgrade', (req, socket, head) => {
    const url = req.url ?? '/'
    if (url.startsWith('/agent')) {
      proxy.ws(req, socket, head, { target: agentTarget })
      return
    }
    // Vite HMR
    proxy.ws(req, socket, head, { target: webTarget })
  })

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      const inUse: NodeJS.ErrnoException = Object.assign(
        new Error(`entry port ${input.entryPort} is already in use (another waw instance?)`),
        { code: err.code },
      )
      input.onError?.(inUse)
      return
    }
    input.onError?.(err)
  })

  const bindHost = input.bindHost?.trim() || resolveEntryProxyHost()
  server.listen(input.entryPort, bindHost)

  return {
    server,
    close: () =>
      new Promise((resolve, reject) => {
        if (!server.listening) {
          resolve()
          return
        }
        server.close((err) => (err ? reject(err) : resolve()))
      }),
  }
}

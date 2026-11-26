// gateway 直接提供 SPA 静态文件。API /health /agent 不走此处。
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { layerLogger } from './logger'

const log = layerLogger('serve-web', 'http')

type FastifyLike = {
  addHook: (
    name: 'onRequest',
    handler: (
      req: { method?: string; url?: string },
      reply: FastifyReplyLike,
      done: (err?: Error) => void,
    ) => unknown,
  ) => void
}

type FastifyReplyLike = {
  header: (name: string, value: string) => void
  code: (status: number) => FastifyReplyLike
  send: (payload: unknown) => void
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
}

function safeFileUnderRoot(root: string, urlPath: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0] ?? '/')
  } catch {
    // 非法百分号转义（如 GET /%）不该 500，直接当作未命中。
    return null
  }
  // win32 下 resolve(root, rel) 会把 /C:/…、//server/share/…、\\?\… 还原成绝对路径；
  // 跨盘时 relative() 返回绝对路径（既不以 .. 开头也不含 .. 段），旧守卫会放行。
  // 先按形式拒绝反斜杠 / NUL / 盘符前缀 / UNC，再要求 relative 结果不是绝对路径。
  if (decoded.includes('\\') || decoded.includes('\0')) return null
  if (decoded.startsWith('//')) return null
  const rel = decoded.replace(/^\/+/, '')
  if (/^[a-zA-Z]:/.test(rel)) return null
  const rootAbs = resolve(root)
  const abs = resolve(rootAbs, rel)
  const relToRoot = relative(rootAbs, abs)
  if (isAbsolute(relToRoot) || relToRoot.startsWith('..') || relToRoot.split(sep).includes('..')) {
    return null
  }
  return abs
}

function sendFile(reply: FastifyReplyLike, file: string): void {
  const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream'
  reply.header('content-type', type)
  reply.send(createReadStream(file))
}

function looksLikeAsset(pathname: string): boolean {
  return /\.[a-zA-Z0-9]+$/.test(pathname)
}

function isBackendPath(pathname: string): boolean {
  return (
    pathname === '/health' ||
    pathname.startsWith('/health/') ||
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/agent' ||
    pathname.startsWith('/agent')
  )
}

export function attachSpaStatic(fastify: FastifyLike, webDist: string): void {
  const root = resolve(webDist)
  const indexHtml = join(root, 'index.html')

  // Fastify 请求 hook 始终传入 done：API 路径必须 done()，否则 /health、/api 会挂死。
  // 静态响应 return reply（thenable），等 send 完成后再 next；此时 reply.sent，不再进 Nest 404。
  fastify.addHook('onRequest', (req, reply, done) => {
    const pathname = (req.url ?? '/').split('?')[0] ?? '/'
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      done()
      return
    }
    if (isBackendPath(pathname)) {
      done()
      return
    }

    const file = safeFileUnderRoot(root, pathname)
    if (file && existsSync(file) && statSync(file).isFile()) {
      log.debug({ pathname, file, event: 'serveWeb.file' }, 'serve static file')
      sendFile(reply, file)
      return reply
    }
    if (looksLikeAsset(pathname)) {
      done()
      return
    }
    if (existsSync(indexHtml)) {
      log.debug({ pathname, event: 'serveWeb.spa' }, 'serve SPA index')
      sendFile(reply, indexHtml)
      return reply
    }
    done()
  })
}

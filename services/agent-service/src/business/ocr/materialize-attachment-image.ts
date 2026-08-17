// 解析用户上传图片到本地路径：共享 UPLOAD_LOCAL_DIR，或带 JWT 拉取网关 content。
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { randomUUID } from 'node:crypto'
import type { AttachmentRef } from '@waw/shared-types'

export function defaultUploadLocalRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots: string[] = []
  const configured = (env.UPLOAD_LOCAL_DIR ?? '').trim()
  if (configured) roots.push(configured)
  roots.push(join(process.cwd(), 'data', 'uploads'))
  roots.push(join(process.cwd(), 'services', 'gateway', 'data', 'uploads'))
  roots.push(join(process.cwd(), '..', 'gateway', 'data', 'uploads'))
  return [...new Set(roots)]
}

/** 在本地 uploads 树中按 attachmentId 查找文件（objectKey = u/{userId}/{id}/{filename}）。 */
export function findLocalUploadByAttachmentId(
  attachmentId: string,
  roots: string[] = defaultUploadLocalRoots(),
): string | null {
  const id = attachmentId.trim()
  if (!id) return null
  for (const root of roots) {
    if (!existsSync(root)) continue
    const usersDir = join(root, 'u')
    if (!existsSync(usersDir)) continue
    let userDirs: string[] = []
    try {
      userDirs = readdirSync(usersDir)
    } catch {
      continue
    }
    for (const user of userDirs) {
      const attDir = join(usersDir, user, id)
      if (!existsSync(attDir) || !statSync(attDir).isDirectory()) continue
      let files: string[] = []
      try {
        files = readdirSync(attDir)
      } catch {
        continue
      }
      for (const f of files) {
        if (f.includes('.part')) continue
        const full = join(attDir, f)
        try {
          if (statSync(full).isFile()) return full
        } catch {
          /* skip */
        }
      }
    }
  }
  return null
}

function resolveFetchUrl(url: string, env: NodeJS.ProcessEnv = process.env): string {
  const trimmed = url.trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  const base = (env.GATEWAY_INTERNAL_URL ?? env.PUBLIC_ORIGIN ?? 'http://127.0.0.1:3000').replace(
    /\/+$/,
    '',
  )
  if (trimmed.startsWith('/')) return `${base}${trimmed}`
  return `${base}/${trimmed}`
}

export async function materializeAttachmentImage(opts: {
  attachment: AttachmentRef
  accessToken?: string
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  fetchImpl?: typeof fetch
}): Promise<{ path: string; cleanup: () => void } | { error: string }> {
  const env = opts.env ?? process.env
  const local = findLocalUploadByAttachmentId(opts.attachment.id, defaultUploadLocalRoots(env))
  if (local) {
    return { path: local, cleanup: () => undefined }
  }

  const url = opts.attachment.url?.trim()
  if (!url) {
    return {
      error: `attachment ${opts.attachment.id} has no local file and no url`,
    }
  }

  const fetchFn = opts.fetchImpl ?? fetch
  const headers: Record<string, string> = {}
  if (opts.accessToken) headers.Authorization = `Bearer ${opts.accessToken}`
  try {
    const res = await fetchFn(resolveFetchUrl(url, env), {
      headers,
      signal: opts.signal,
    })
    if (!res.ok) {
      return { error: `fetch attachment failed: HTTP ${res.status}` }
    }
    const buf = Buffer.from(await res.arrayBuffer())
    const dir = join(tmpdir(), 'waw-read-image')
    mkdirSync(dir, { recursive: true })
    const ext = guessExt(opts.attachment.filename, opts.attachment.contentType)
    const path = join(dir, `${opts.attachment.id}-${randomUUID()}${ext}`)
    await pipeline(Readable.from(buf), createWriteStream(path))
    return {
      path,
      cleanup: () => {
        try {
          unlinkSync(path)
        } catch {
          /* ignore */
        }
      },
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

function guessExt(filename: string, contentType: string): string {
  const fromName = filename.includes('.') ? filename.slice(filename.lastIndexOf('.')) : ''
  if (fromName && fromName.length <= 8) return fromName
  if (contentType.includes('png')) return '.png'
  if (contentType.includes('webp')) return '.webp'
  if (contentType.includes('gif')) return '.gif'
  return '.jpg'
}

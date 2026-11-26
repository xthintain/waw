// 上传客户端：小文件直传、大文件分块并行、SHA-256 秒传、图片压缩（Q26/Q71）。
import { UPLOAD_POLICY, type Attachment, type UploadInitResponse } from '@waw/shared-types'
import { getAuthToken } from './api'
import { Sha256 } from '../lib/sha256'
import { createLogger } from '../shared/logger'

const log = createLogger('upload')
const API_BASE = import.meta.env.VITE_API_URL ?? '/api'

export interface UploadProgress {
  attachmentId: string
  filename: string
  loaded: number
  total: number
  phase: 'hash' | 'init' | 'upload' | 'complete' | 'done' | 'error'
  error?: string
  attachment?: Attachment
}

export async function sha256Hex(file: Blob): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (subtle) {
    const buf = await file.arrayBuffer()
    const hash = await subtle.digest('SHA-256', buf)
    return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
  }
  return sha256BlobHex(file)
}

/**
 * `crypto.subtle` 缺失（http://<主机名>:8080 等非安全上下文）时的纯 JS 兜底。
 * 逐块读入，避免把大文件一次性灌进内存。
 */
export async function sha256BlobHex(file: Blob): Promise<string> {
  const hasher = new Sha256()
  const chunkSize = 1024 * 1024
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, file.size)
    const view = await file.slice(offset, end).arrayBuffer()
    hasher.update(new Uint8Array(view))
  }
  return hasher.digestHex()
}

async function authFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  const token = getAuthToken()
  if (token) {
    headers.set('authorization', `Bearer ${token}`)
  }
  return fetch(`${API_BASE}${path}`, { ...init, headers })
}

/** 图片：长边 ≤2048、尝试压到接近 200KB（附录 A），输出 webp/jpeg。 */
export async function compressImageIfNeeded(file: File): Promise<File> {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') {
    return file
  }
  if (file.size <= 200 * 1024 && file.type === 'image/webp') {
    return file
  }
  try {
    const bitmap = await createImageBitmap(file)
    const maxSide = 2048
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const w = Math.max(1, Math.round(bitmap.width * scale))
    const h = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      return file
    }
    ctx.drawImage(bitmap, 0, 0, w, h)
    bitmap.close()
    let quality = 0.85
    let blob: Blob | null = await new Promise((r) => canvas.toBlob(r, 'image/webp', quality))
    while (blob && blob.size > 200 * 1024 && quality > 0.5) {
      quality -= 0.1
      blob = await new Promise((r) => canvas.toBlob(r, 'image/webp', quality))
    }
    if (!blob) {
      return file
    }
    const name = file.name.replace(/\.\w+$/, '') + '.webp'
    log.info('image compressed', { from: file.size, to: blob.size, name })
    return new File([blob], name, { type: 'image/webp' })
  } catch (err) {
    log.warn('image compress failed, using original', {
      err: err instanceof Error ? err.message : String(err),
    })
    return file
  }
}

export async function uploadFile(
  file: File,
  onProgress?: (p: UploadProgress) => void,
): Promise<Attachment> {
  const prepared = await compressImageIfNeeded(file)
  const emit = (partial: Partial<UploadProgress> & Pick<UploadProgress, 'phase'>) => {
    onProgress?.({
      attachmentId: partial.attachmentId ?? '',
      filename: prepared.name,
      loaded: partial.loaded ?? 0,
      total: prepared.size,
      phase: partial.phase,
      error: partial.error,
      attachment: partial.attachment,
    })
  }

  emit({ phase: 'hash' })
  const contentHash = await sha256Hex(prepared)
  emit({ phase: 'init' })
  const initRes = await authFetch('/uploads/init', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      filename: prepared.name,
      size: prepared.size,
      contentType: prepared.type || 'application/octet-stream',
      contentHash,
    }),
  })
  if (!initRes.ok) {
    const msg = await initRes.text()
    emit({ phase: 'error', error: msg })
    throw new Error(msg || `init failed ${initRes.status}`)
  }
  const init = (await initRes.json()) as UploadInitResponse
  if (init.deduped && init.attachment) {
    emit({
      phase: 'done',
      attachmentId: init.attachmentId,
      loaded: prepared.size,
      attachment: init.attachment,
    })
    return init.attachment
  }

  emit({ phase: 'upload', attachmentId: init.attachmentId })
  if (init.mode === 'direct' && init.uploadUrl) {
    await putBinary(init.uploadUrl, prepared, prepared.type || 'application/octet-stream')
  } else {
    await uploadMultipart(prepared, init, (loaded) =>
      emit({ phase: 'upload', attachmentId: init.attachmentId, loaded }),
    )
  }

  emit({ phase: 'complete', attachmentId: init.attachmentId, loaded: prepared.size })
  const doneRes = await authFetch(`/uploads/${init.attachmentId}/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contentHash, partCount: init.partCount }),
  })
  if (!doneRes.ok) {
    throw new Error(`complete failed ${doneRes.status}`)
  }
  const attachment = (await doneRes.json()) as Attachment
  emit({ phase: 'done', attachmentId: attachment.id, loaded: prepared.size, attachment })
  return attachment
}

async function uploadMultipart(
  file: File,
  init: UploadInitResponse,
  onLoaded: (n: number) => void,
): Promise<void> {
  const partSize = init.partSize ?? UPLOAD_POLICY.partSizeBytes
  const partCount = init.partCount ?? Math.ceil(file.size / partSize)
  let loaded = 0
  const queue = Array.from({ length: partCount }, (_, i) => i + 1)
  const workers = Array.from({ length: UPLOAD_POLICY.maxParallelParts }, async () => {
    while (queue.length) {
      const n = queue.shift()
      if (n === undefined) {
        return
      }
      const start = (n - 1) * partSize
      const blob = file.slice(start, Math.min(start + partSize, file.size))
      const urlRes = await authFetch(`/uploads/${init.attachmentId}/parts/${n}`)
      if (!urlRes.ok) {
        throw new Error(`part url ${n} failed`)
      }
      const { uploadUrl } = (await urlRes.json()) as { uploadUrl: string }
      const put = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'content-type': 'application/octet-stream',
          authorization: `Bearer ${getAuthToken() ?? ''}`,
        },
        body: blob,
      })
      if (!put.ok) {
        throw new Error(`part ${n} put failed`)
      }
      loaded += blob.size
      onLoaded(loaded)
    }
  })
  await Promise.all(workers)
}

async function putBinary(url: string, body: Blob, contentType: string): Promise<void> {
  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      'content-type': contentType,
      authorization: `Bearer ${getAuthToken() ?? ''}`,
    },
    body,
  })
  if (!res.ok) {
    throw new Error(`put failed ${res.status}`)
  }
}

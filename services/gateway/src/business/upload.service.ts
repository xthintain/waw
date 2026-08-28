// UploadService：附件 init / 直传·分块 / complete / 秒传 / 限流（Q50/Q48）。
import { createHash, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import {
  UPLOAD_POLICY,
  type Attachment,
  type UploadCompleteRequest,
  type UploadInitRequest,
  type UploadInitResponse,
  type UploadPartUrlResponse,
} from '@waw/shared-types'
import type { Logger } from 'pino'
import type { ObjectStorage } from './object-storage'
import { UploadPolicyError, assertUploadAllowed, chooseMode, partCountFor } from './upload-policy'
import { layerLogger } from '../shared/logger'

const log = layerLogger('upload-service', 'db')

interface UploadSession {
  attachment: Attachment
  mode: 'direct' | 'multipart'
  objectKey: string
  partKeys: string[]
  receivedParts: Set<number>
  partCount: number
}

class HourlyLimiter {
  private readonly hits = new Map<string, number[]>()
  constructor(private readonly limit: number) {}
  check(userId: string): void {
    const now = Date.now()
    const windowStart = now - 60 * 60 * 1000
    const arr = (this.hits.get(userId) ?? []).filter((t) => t >= windowStart)
    if (arr.length >= this.limit) {
      log.warn({ userId, event: 'upload.rateLimit' }, 'upload rate limit exceeded')
      throw new UploadPolicyError('upload rate limit exceeded', 'RATE_LIMIT')
    }
    arr.push(now)
    this.hits.set(userId, arr)
  }
}

export class UploadService {
  private readonly sessions = new Map<string, UploadSession>()
  private readonly byHash = new Map<string, Attachment>()
  private readonly byId = new Map<string, Attachment>()
  private readonly objectKeys = new Map<string, string>()
  private readonly limiter = new HourlyLimiter(UPLOAD_POLICY.rateLimitPerHour)

  constructor(
    private readonly storage: ObjectStorage,
    private readonly log: Logger,
    private readonly publicApiBase: string,
  ) {}

  init(userId: string, req: UploadInitRequest): UploadInitResponse {
    this.limiter.check(userId)
    assertUploadAllowed(req)

    if (req.contentHash) {
      const hit = this.byHash.get(`${userId}:${req.contentHash}`)
      if (hit && hit.status === 'ready') {
        this.log.info({ userId, attachmentId: hit.id }, 'upload deduped')
        log.info({ userId, attachmentId: hit.id, event: 'upload.init.dedup' }, 'upload deduped')
        return {
          attachmentId: hit.id,
          mode: 'direct',
          deduped: true,
          attachment: this.withUrls(hit),
        }
      }
    }

    const id = randomUUID()
    const mode = chooseMode(req.size)
    const objectKey = `u/${userId}/${id}/${safeName(req.filename)}`
    const attachment: Attachment = {
      id,
      userId,
      filename: req.filename,
      contentType: req.contentType.split(';')[0]!.trim().toLowerCase(),
      size: req.size,
      contentHash: req.contentHash,
      status: 'pending',
      createdAt: new Date().toISOString(),
    }
    const partCount = mode === 'multipart' ? partCountFor(req.size) : 1
    this.sessions.set(id, {
      attachment,
      mode,
      objectKey,
      partKeys: [],
      receivedParts: new Set(),
      partCount,
    })
    this.objectKeys.set(id, objectKey)
    this.byId.set(id, attachment)
    this.log.info({ userId, attachmentId: id, mode, size: req.size }, 'upload init')
    log.info(
      { userId, attachmentId: id, mode, size: req.size, event: 'upload.init.done' },
      'upload init done',
    )

    if (mode === 'direct') {
      return { attachmentId: id, mode, uploadUrl: this.proxyPutUrl(id) }
    }
    return {
      attachmentId: id,
      mode,
      partSize: UPLOAD_POLICY.partSizeBytes,
      partCount,
    }
  }

  partUrl(userId: string, attachmentId: string, partNumber: number): UploadPartUrlResponse {
    const s = this.requireSession(userId, attachmentId)
    if (s.mode !== 'multipart') {
      log.warn({ userId, attachmentId, event: 'upload.partUrl.failed' }, 'not multipart')
      throw new UploadPolicyError('not multipart', 'BAD_NAME')
    }
    if (partNumber < 1 || partNumber > s.partCount) {
      log.warn(
        { userId, attachmentId, partNumber, event: 'upload.partUrl.failed' },
        'bad part number',
      )
      throw new UploadPolicyError('bad part number', 'BAD_NAME')
    }
    return { partNumber, uploadUrl: this.proxyPartPutUrl(attachmentId, partNumber) }
  }

  async putDirect(
    userId: string,
    attachmentId: string,
    body: Buffer,
    contentType?: string,
  ): Promise<void> {
    const s = this.requireSession(userId, attachmentId)
    if (s.mode !== 'direct') {
      log.warn({ userId, attachmentId, event: 'upload.putDirect.failed' }, 'use multipart parts')
      throw new UploadPolicyError('use multipart parts', 'BAD_NAME')
    }
    await this.storage.putObject(
      s.objectKey,
      body,
      body.length,
      contentType ?? s.attachment.contentType,
    )
    s.attachment.status = 'uploading'
    this.log.info({ attachmentId, bytes: body.length }, 'direct put ok')
    log.info(
      { userId, attachmentId, bytes: body.length, event: 'upload.putDirect.done' },
      'direct put done',
    )
  }

  async putPart(
    userId: string,
    attachmentId: string,
    partNumber: number,
    body: Buffer,
  ): Promise<void> {
    const s = this.requireSession(userId, attachmentId)
    if (s.mode !== 'multipart') {
      log.warn({ userId, attachmentId, event: 'upload.putPart.failed' }, 'not multipart')
      throw new UploadPolicyError('not multipart', 'BAD_NAME')
    }
    if (partNumber < 1 || partNumber > s.partCount) {
      log.warn(
        { userId, attachmentId, partNumber, event: 'upload.putPart.failed' },
        'bad part number',
      )
      throw new UploadPolicyError('bad part number', 'BAD_NAME')
    }
    const partKey = `${s.objectKey}.part${partNumber}`
    await this.storage.putObject(partKey, body, body.length, 'application/octet-stream')
    s.partKeys[partNumber - 1] = partKey
    s.receivedParts.add(partNumber)
    s.attachment.status = 'uploading'
    this.log.info({ attachmentId, partNumber, bytes: body.length }, 'part put ok')
    log.info(
      { userId, attachmentId, partNumber, bytes: body.length, event: 'upload.putPart.done' },
      'part put done',
    )
  }

  async complete(
    userId: string,
    attachmentId: string,
    body: UploadCompleteRequest,
  ): Promise<Attachment> {
    const s = this.requireSession(userId, attachmentId)
    if (s.mode === 'multipart') {
      if (s.receivedParts.size !== s.partCount) {
        log.warn(
          {
            userId,
            attachmentId,
            got: s.receivedParts.size,
            want: s.partCount,
            event: 'upload.complete.failed',
          },
          'missing parts',
        )
        throw new UploadPolicyError(
          `missing parts: got ${s.receivedParts.size}/${s.partCount}`,
          'BAD_NAME',
        )
      }
      const keys = Array.from({ length: s.partCount }, (_, i) => s.partKeys[i]!)
      await this.storage.composeObjects(s.objectKey, keys, s.attachment.contentType)
    } else if (!(await this.storage.objectExists(s.objectKey))) {
      throw new UploadPolicyError('object not uploaded', 'BAD_NAME')
    }

    if (body.contentHash) {
      s.attachment.contentHash = body.contentHash
    }
    s.attachment.status = 'ready'
    const ready = this.withUrls(s.attachment)
    this.byId.set(attachmentId, ready)
    this.objectKeys.set(attachmentId, s.objectKey)
    if (ready.contentHash) {
      this.byHash.set(`${userId}:${ready.contentHash}`, ready)
    }
    this.sessions.delete(attachmentId)
    this.log.info({ attachmentId, userId }, 'upload complete')
    log.info({ userId, attachmentId, event: 'upload.complete.done' }, 'upload complete done')
    return ready
  }

  get(userId: string, attachmentId: string): Attachment {
    const a = this.byId.get(attachmentId)
    if (!a || a.userId !== userId) {
      log.warn({ userId, attachmentId, event: 'upload.get.failed' }, 'attachment not found')
      throw new UploadPolicyError('attachment not found', 'BAD_NAME')
    }
    return this.withUrls(a)
  }

  getMany(userId: string, ids: string[]): Attachment[] {
    return ids.map((id) => this.get(userId, id))
  }

  async openStream(
    userId: string,
    attachmentId: string,
  ): Promise<{ stream: Readable; attachment: Attachment }> {
    const a = this.get(userId, attachmentId)
    if (a.status !== 'ready') {
      log.warn({ userId, attachmentId, event: 'upload.openStream.failed' }, 'attachment not ready')
      throw new UploadPolicyError('attachment not ready', 'BAD_NAME')
    }
    const key = this.objectKeys.get(attachmentId)
    if (!key) {
      log.warn({ userId, attachmentId, event: 'upload.openStream.failed' }, 'object key missing')
      throw new UploadPolicyError('object key missing', 'BAD_NAME')
    }
    return { stream: await this.storage.getObject(key), attachment: a }
  }

  hashBuffer(buf: Buffer): string {
    return createHash('sha256').update(buf).digest('hex')
  }

  private requireSession(userId: string, id: string): UploadSession {
    const s = this.sessions.get(id)
    if (!s || s.attachment.userId !== userId) {
      log.warn({ userId, id, event: 'upload.session.missing' }, 'upload session not found')
      throw new UploadPolicyError('upload session not found', 'BAD_NAME')
    }
    return s
  }

  private withUrls(a: Attachment): Attachment {
    const url = `${this.publicApiBase}/uploads/${a.id}/content`
    return {
      ...a,
      url,
      thumbUrl: a.contentType.startsWith('image/') ? url : undefined,
    }
  }

  private proxyPutUrl(id: string): string {
    return `${this.publicApiBase}/uploads/${id}/content`
  }

  private proxyPartPutUrl(id: string, part: number): string {
    return `${this.publicApiBase}/uploads/${id}/parts/${part}`
  }
}

function safeName(name: string): string {
  return name.replace(/[^\w.\-()+@]/g, '_').slice(0, 180)
}

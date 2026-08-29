// 附件元数据临时缓存（Q48 附件 / 网关重启后自愈）。
// 权威在 UploadService 内存 Map；本缓存为 JSON 快照：进程崩溃/重启后可恢复索引，
// 避免「文件还在、元数据（byId）丢了 → GET content 400」。
// 「附件丢了就刷新状态」：内存未命中 → 读缓存 → 仍未命中 → 扫本地 uploads 树按 id 重建并回写。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Attachment } from '@waw/shared-types'
import { layerLogger } from '../shared/logger'

const log = layerLogger('upload-cache', 'db')

export interface AttachmentCacheRecord {
  id: string
  userId: string
  filename: string
  contentType: string
  size: number
  contentHash?: string
  status: Attachment['status']
  url?: string
  thumbUrl?: string
  createdAt: string
  objectKey: string
}

export class AttachmentCache {
  private readonly tmp: string

  constructor(private readonly file: string) {
    this.tmp = `${file}.tmp`
  }

  /** 启动时读快照，返回 id → record；文件缺失/损坏时返回空（后续磁盘兜底自愈）。 */
  load(): Record<string, AttachmentCacheRecord> {
    if (!existsSync(this.file)) {
      return {}
    }
    try {
      const raw = readFileSync(this.file, 'utf8')
      const data = JSON.parse(raw) as { attachments?: Record<string, AttachmentCacheRecord> } | null
      if (data && typeof data === 'object' && data.attachments) {
        const count = Object.keys(data.attachments).length
        log.info({ count, event: 'uploadCache.load.done' }, 'upload cache loaded')
        return data.attachments
      }
      return {}
    } catch (err) {
      log.warn(
        { err: err instanceof Error ? err.message : String(err), event: 'uploadCache.load.failed' },
        'upload cache load failed, will rebuild from disk',
      )
      return {}
    }
  }

  /** 原子写快照（写 tmp → rename）。网关单实例、事件循环内同步执行，无并发竞争。 */
  save(records: Record<string, AttachmentCacheRecord>): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(this.tmp, JSON.stringify({ attachments: records }), 'utf8')
      renameSync(this.tmp, this.file)
    } catch (err) {
      log.warn(
        { err: err instanceof Error ? err.message : String(err), event: 'uploadCache.save.failed' },
        'upload cache save failed',
      )
    }
  }
}

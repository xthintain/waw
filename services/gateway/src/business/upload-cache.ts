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
    const { records, parsed } = this.read()
    if (parsed) {
      log.info(
        { count: Object.keys(records).length, event: 'uploadCache.load.done' },
        'upload cache loaded',
      )
    }
    return records
  }

  /**
   * 写快照：先合并磁盘上已有记录（调用方只传单条），再整体原子替换。
   * 网关单实例、事件循环内同步执行，无并发竞争。
   */
  save(records: Record<string, AttachmentCacheRecord>): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const merged = { ...this.read().records, ...records }
      const payload = JSON.stringify({ attachments: merged })
      writeFileSync(this.tmp, payload, 'utf8')
      try {
        renameSync(this.tmp, this.file)
      } catch (err) {
        // Windows 上目标文件被占用/扫描时 rename 可能失败，退化为直接覆写最终文件。
        log.warn(
          {
            err: err instanceof Error ? err.message : String(err),
            event: 'uploadCache.rename.failed',
          },
          'rename failed, writing in place',
        )
        writeFileSync(this.file, payload, 'utf8')
      }
    } catch (err) {
      log.warn(
        { err: err instanceof Error ? err.message : String(err), event: 'uploadCache.save.failed' },
        'upload cache save failed',
      )
    }
  }

  private read(): { records: Record<string, AttachmentCacheRecord>; parsed: boolean } {
    if (!existsSync(this.file)) {
      return { records: {}, parsed: false }
    }
    try {
      const raw = readFileSync(this.file, 'utf8')
      const data = JSON.parse(raw) as { attachments?: Record<string, AttachmentCacheRecord> } | null
      if (data && typeof data === 'object' && data.attachments) {
        return { records: data.attachments, parsed: true }
      }
      return { records: {}, parsed: false }
    } catch (err) {
      log.warn(
        { err: err instanceof Error ? err.message : String(err), event: 'uploadCache.load.failed' },
        'upload cache load failed, will rebuild from disk',
      )
      return { records: {}, parsed: false }
    }
  }
}

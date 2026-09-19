// 启动时清一次过期图片 data URL 缓存，之后按天扫描（条目 TTL 默认 30 天）。
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import {
  DEFAULT_IMAGE_B64_CACHE_SWEEP_MS,
  loadImageB64CacheSettings,
  sweepExpiredImageB64Cache,
} from '../business/ocr/image-b64-cache'
import { layerLogger } from './logger'

const log = layerLogger('image-b64-cache', 'sys', 'basic')

@Injectable()
export class ImageB64CacheJanitor implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null

  onModuleInit(): void {
    const settings = loadImageB64CacheSettings()
    const intervalRaw = (
      process.env.IMAGE_B64_CACHE_SWEEP_MS ?? String(DEFAULT_IMAGE_B64_CACHE_SWEEP_MS)
    ).trim()
    const intervalMs = Number(intervalRaw)
    const removed = sweepExpiredImageB64Cache(settings)
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      log.info(
        { dir: settings.dir, ttlMs: settings.ttlMs, removed },
        'image b64 cache janitor (no interval)',
      )
      return
    }
    this.timer = setInterval(
      () => sweepExpiredImageB64Cache(loadImageB64CacheSettings()),
      intervalMs,
    )
    this.timer.unref?.()
    log.info(
      { dir: settings.dir, ttlMs: settings.ttlMs, sweepMs: intervalMs, removed },
      'image b64 cache janitor started',
    )
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}

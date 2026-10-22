// ObjectStorage：对象读写抽象。MinIO 优先；未配置时落本地盘（开发/测试可跑通，Q71）。
import { createReadStream, createWriteStream, existsSync, mkdirSync, promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import * as Minio from 'minio'
import type { Logger } from 'pino'
import { layerLogger } from '../shared/logger'

const log = layerLogger('object-storage', 'db')

export interface LocalFileRef {
  filename: string
  size: number
}

export interface ObjectStorage {
  kind: 'minio' | 'local'
  putObject(key: string, body: Buffer | Readable, size: number, contentType: string): Promise<void>
  getObject(key: string): Promise<Readable>
  objectExists(key: string): Promise<boolean>
  removeObject(key: string): Promise<void>
  /** 直传预签名；本地模式返回 null，走网关代理 */
  presignPut(key: string, expirySec: number): Promise<string | null>
  /** 分块合并：按序读 source → 写 target → 删 source */
  composeObjects(targetKey: string, sourceKeys: string[], contentType: string): Promise<void>
  /** 本地盘兜底：在 data/uploads/u/{userId}/{id}/ 下找第一个非 part 文件（方案 A 附件自愈） */
  findLocalByAttachmentId(userId: string, attachmentId: string): Promise<LocalFileRef | null>
}

export async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const c of stream) {
    chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
  }
  return Buffer.concat(chunks)
}

export function createObjectStorage(env: NodeJS.ProcessEnv, log: Logger): ObjectStorage {
  const endPoint = env.MINIO_ENDPOINT
  const accessKey = env.MINIO_ACCESS_KEY
  const secretKey = env.MINIO_SECRET_KEY
  if (endPoint && accessKey && secretKey) {
    log.info({ event: 'objectStorage.init', kind: 'minio' }, 'using minio object storage')
    return new MinioObjectStorage(
      {
        endPoint,
        port: Number(env.MINIO_PORT ?? 9000),
        useSSL: env.MINIO_USE_SSL === 'true',
        accessKey,
        secretKey,
        bucket: env.MINIO_BUCKET ?? 'agent-workspace',
      },
      log,
    )
  }
  const root = env.UPLOAD_LOCAL_DIR ?? join(process.cwd(), 'data', 'uploads')
  log.warn(
    { root, event: 'objectStorage.init' },
    'MINIO_* not set; using local filesystem object storage',
  )
  return new LocalObjectStorage(root)
}

async function defaultCompose(
  storage: ObjectStorage,
  targetKey: string,
  sourceKeys: string[],
  contentType: string,
): Promise<void> {
  const started = Date.now()
  log.info(
    { targetKey, count: sourceKeys.length, event: 'objectStorage.compose.start' },
    'compose objects start',
  )
  try {
    const chunks: Buffer[] = []
    for (const k of sourceKeys) {
      chunks.push(await streamToBuffer(await storage.getObject(k)))
    }
    const body = Buffer.concat(chunks)
    await storage.putObject(targetKey, body, body.length, contentType)
    for (const k of sourceKeys) {
      await storage.removeObject(k)
    }
    log.info(
      { targetKey, ms: Date.now() - started, event: 'objectStorage.compose.done' },
      'compose objects done',
    )
  } catch (err) {
    log.error(
      {
        targetKey,
        err: err instanceof Error ? err.message : String(err),
        ms: Date.now() - started,
        event: 'objectStorage.compose.failed',
      },
      'compose objects failed',
    )
    throw err
  }
}

class LocalObjectStorage implements ObjectStorage {
  readonly kind = 'local' as const
  constructor(private readonly root: string) {
    mkdirSync(root, { recursive: true })
  }

  private path(key: string): string {
    return join(this.root, key)
  }

  async putObject(key: string, body: Buffer | Readable, _size: number, _ct: string): Promise<void> {
    const p = this.path(key)
    mkdirSync(dirname(p), { recursive: true })
    if (Buffer.isBuffer(body)) {
      await fs.writeFile(p, body)
      log.debug({ key, event: 'objectStorage.put.done' }, 'local put done')
      return
    }
    await pipeline(body, createWriteStream(p))
    log.debug({ key, event: 'objectStorage.put.done' }, 'local put done')
  }

  async getObject(key: string): Promise<Readable> {
    log.debug({ key, event: 'objectStorage.get.start' }, 'local get start')
    return createReadStream(this.path(key))
  }

  async objectExists(key: string): Promise<boolean> {
    return existsSync(this.path(key))
  }

  async removeObject(key: string): Promise<void> {
    await fs.unlink(this.path(key)).catch(() => undefined)
  }

  async presignPut(_key: string, _expirySec: number): Promise<string | null> {
    return null
  }

  composeObjects(targetKey: string, sourceKeys: string[], contentType: string): Promise<void> {
    return defaultCompose(this, targetKey, sourceKeys, contentType)
  }

  async findLocalByAttachmentId(
    userId: string,
    attachmentId: string,
  ): Promise<LocalFileRef | null> {
    const dir = this.path(join('u', userId, attachmentId))
    if (!existsSync(dir)) {
      return null
    }
    let entries: string[] = []
    try {
      entries = await fs.readdir(dir)
    } catch {
      return null
    }
    for (const f of entries) {
      if (f.includes('.part')) continue
      const full = join(dir, f)
      try {
        const st = await fs.stat(full)
        if (st.isFile()) {
          return { filename: f, size: st.size }
        }
      } catch {
        /* skip */
      }
    }
    return null
  }
}

interface MinioCfg {
  endPoint: string
  port: number
  useSSL: boolean
  accessKey: string
  secretKey: string
  bucket: string
}

class MinioObjectStorage implements ObjectStorage {
  readonly kind = 'minio' as const
  private readonly client: Minio.Client
  private ready: Promise<void>

  constructor(
    private readonly cfg: MinioCfg,
    log: Logger,
  ) {
    this.client = new Minio.Client({
      endPoint: cfg.endPoint,
      port: cfg.port,
      useSSL: cfg.useSSL,
      accessKey: cfg.accessKey,
      secretKey: cfg.secretKey,
    })
    this.ready = this.ensureBucket(log)
  }

  private async ensureBucket(log: Logger): Promise<void> {
    try {
      const exists = await this.client.bucketExists(this.cfg.bucket)
      if (!exists) {
        await this.client.makeBucket(this.cfg.bucket, '')
        log.info({ bucket: this.cfg.bucket }, 'minio bucket created')
      }
    } catch (err) {
      // MinIO 可选：启动期探活失败不得 reject 为 unhandledRejection 打崩 gateway。
      // 仅记日志降级；后续 put/get 等操作各自 await this.ready（本 Promise 已 resolve）
      // 并由其调用方如实上报真实错误，不掩盖运行期故障。
      log.warn(
        {
          bucket: this.cfg.bucket,
          endpoint: this.cfg.endPoint,
          err: err instanceof Error ? err.message : String(err),
          event: 'objectStorage.init.degraded',
        },
        'minio unreachable at init; bucket not pre-created',
      )
    }
  }

  async putObject(
    key: string,
    body: Buffer | Readable,
    size: number,
    contentType: string,
  ): Promise<void> {
    log.debug({ key, event: 'objectStorage.put.start' }, 'minio put start')
    await this.ready
    const stream = Buffer.isBuffer(body) ? Readable.from(body) : body
    await this.client.putObject(this.cfg.bucket, key, stream, size, { 'Content-Type': contentType })
    log.debug({ key, event: 'objectStorage.put.done' }, 'minio put done')
  }

  async getObject(key: string): Promise<Readable> {
    log.debug({ key, event: 'objectStorage.get.start' }, 'minio get start')
    await this.ready
    return this.client.getObject(this.cfg.bucket, key)
  }

  async objectExists(key: string): Promise<boolean> {
    await this.ready
    try {
      await this.client.statObject(this.cfg.bucket, key)
      return true
    } catch {
      return false
    }
  }

  async removeObject(key: string): Promise<void> {
    await this.ready
    await this.client.removeObject(this.cfg.bucket, key).catch(() => undefined)
  }

  async presignPut(key: string, expirySec: number): Promise<string | null> {
    await this.ready
    return this.client.presignedPutObject(this.cfg.bucket, key, expirySec)
  }

  composeObjects(targetKey: string, sourceKeys: string[], contentType: string): Promise<void> {
    return defaultCompose(this, targetKey, sourceKeys, contentType)
  }

  async findLocalByAttachmentId(): Promise<LocalFileRef | null> {
    return null
  }
}

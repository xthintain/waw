// 附件上传与引用契约。

export interface Attachment {
  id: string
  userId: string
  filename: string
  contentType: string
  size: number
  /** SHA-256 hex；秒传与完整性校验 */
  contentHash?: string
  status: 'pending' | 'uploading' | 'ready' | 'failed'
  /** 可读下载/预览 URL（短 TTL 预签名或网关代理） */
  url?: string
  /** 图片缩略图 URL（可选） */
  thumbUrl?: string
  createdAt: string
}

/** 消息内轻量引用（不重复传大字段）。 */
export type AttachmentRef = Pick<
  Attachment,
  'id' | 'filename' | 'contentType' | 'size' | 'url' | 'thumbUrl'
>

/** 上传策略常量（前后端共用，避免魔法数漂移）。 */
export const UPLOAD_POLICY = {
  /** ≤ 此值直传；> 走分块（字节） */
  chunkThresholdBytes: 16 * 1024 * 1024,
  /** 单文件上限 */
  maxFileBytes: 50 * 1024 * 1024,
  /** 分块大小（大文件） */
  partSizeBytes: 8 * 1024 * 1024,
  /** 分块并行上限 */
  maxParallelParts: 3,
  /** 用户上传限流：次/小时（Q50） */
  rateLimitPerHour: 10,
  /** 允许的 MIME 前缀/精确值 */
  allowedMime: [
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'application/pdf',
    'text/plain',
    'text/markdown',
    'text/csv',
    'application/json',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ],
} as const

export interface UploadInitRequest {
  filename: string
  size: number
  contentType: string
  /** 可选：客户端预计算 SHA-256，用于秒传 */
  contentHash?: string
}

export interface UploadInitResponse {
  attachmentId: string
  /** direct=小文件一次 PUT；multipart=分块 */
  mode: 'direct' | 'multipart'
  /** 秒传命中：已有 ready 附件，无需再传 */
  deduped?: boolean
  attachment?: Attachment
  /** direct：整文件上传 URL */
  uploadUrl?: string
  /** multipart */
  partSize?: number
  partCount?: number
}

export interface UploadPartUrlResponse {
  partNumber: number
  uploadUrl: string
}

export interface UploadCompleteRequest {
  /** 可选二次校验 */
  contentHash?: string
  partCount?: number
}

/** agent 运行向浏览器推送的事件（WebSocket 服务端 → 浏览器） */

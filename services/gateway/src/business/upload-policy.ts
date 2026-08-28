// 上传策略校验：MIME 白名单、大小上限（Q48 / UPLOAD_POLICY）。
import { UPLOAD_POLICY } from '@waw/shared-types'
import { layerLogger } from '../shared/logger'

const log = layerLogger('upload-policy', 'sys')

export class UploadPolicyError extends Error {
  constructor(
    message: string,
    readonly code: 'TOO_LARGE' | 'BAD_TYPE' | 'BAD_NAME' | 'RATE_LIMIT',
  ) {
    super(message)
    this.name = 'UploadPolicyError'
  }
}

export function assertUploadAllowed(input: {
  filename: string
  size: number
  contentType: string
}): void {
  if (
    !input.filename ||
    input.filename.includes('..') ||
    input.filename.includes('/') ||
    input.filename.includes('\\')
  ) {
    log.warn(
      { code: 'BAD_NAME', filename: input.filename, event: 'uploadPolicy.reject' },
      'invalid filename',
    )
    throw new UploadPolicyError('invalid filename', 'BAD_NAME')
  }
  if (input.size <= 0 || input.size > UPLOAD_POLICY.maxFileBytes) {
    log.warn(
      { code: 'TOO_LARGE', size: input.size, event: 'uploadPolicy.reject' },
      'file too large',
    )
    throw new UploadPolicyError(
      `file size must be 1..${UPLOAD_POLICY.maxFileBytes} bytes`,
      'TOO_LARGE',
    )
  }
  const mime = input.contentType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (!(UPLOAD_POLICY.allowedMime as readonly string[]).includes(mime)) {
    log.warn({ code: 'BAD_TYPE', mime, event: 'uploadPolicy.reject' }, 'content type not allowed')
    throw new UploadPolicyError(`content type not allowed: ${mime}`, 'BAD_TYPE')
  }
  log.debug(
    { filename: input.filename, size: input.size, event: 'uploadPolicy.allowed' },
    'upload allowed',
  )
}

export function chooseMode(size: number): 'direct' | 'multipart' {
  return size <= UPLOAD_POLICY.chunkThresholdBytes ? 'direct' : 'multipart'
}

export function partCountFor(size: number): number {
  return Math.ceil(size / UPLOAD_POLICY.partSizeBytes)
}

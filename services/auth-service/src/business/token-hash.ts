// Refresh token 哈希（单一职责）。
// 关键决策：refresh token 是高熵随机令牌，用 SHA-256 存储，不用 bcrypt。
// 原因：bcrypt 对输入有 72 字节硬截断，JWT > 72 字节且同前缀令牌会被判同（共享 header+payload 前缀），
// 造成"不同 refresh token 哈希相同"的安全漏洞。bcrypt 仅用于低熵密码（password.ts）。
import { createHash, timingSafeEqual } from 'node:crypto'
import { layerLogger } from '../shared/logger'

const log = layerLogger('TokenHash', 'auth', 'basic')

export function hashRefreshToken(token: string): string {
  log.debug({ event: 'tokenhash.create' }, 'refresh token hash create')
  return createHash('sha256').update(token).digest('hex')
}

export function verifyRefreshToken(token: string, storedHash: string): boolean {
  const candidate = hashRefreshToken(token)
  const a = Buffer.from(candidate, 'utf8')
  const b = Buffer.from(storedHash, 'utf8')
  if (a.length !== b.length) {
    log.debug(
      { event: 'tokenhash.verify.failed', reason: 'length_mismatch' },
      'refresh token verify failed',
    )
    return false
  }
  const ok = timingSafeEqual(a, b)
  log.debug({ event: 'tokenhash.verify.done', ok }, 'refresh token verify done')
  return ok
}

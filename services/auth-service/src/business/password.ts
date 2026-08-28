// 密码策略与哈希（Q：用户设定"标准 8 位 + 基础复杂度"）。
// 单一职责：策略校验 + bcrypt 哈希/校验，不含业务流程。
import bcrypt from 'bcrypt'
import { layerLogger } from '../shared/logger'

const ROUNDS = 10

const log = layerLogger('Password', 'auth', 'basic')

export interface PasswordPolicyResult {
  ok: boolean
  reason?: string
}

/** 标准 8 位 + 基础复杂度：≥8 字符、含字母、含数字。 */
export function validatePasswordPolicy(password: string): PasswordPolicyResult {
  if (password.length < 8) {
    log.debug(
      { event: 'password.policy.failed', reason: 'too_short' },
      'password policy check failed',
    )
    return { ok: false, reason: '密码至少 8 位' }
  }
  if (!/[a-zA-Z]/.test(password)) {
    log.debug(
      { event: 'password.policy.failed', reason: 'no_letter' },
      'password policy check failed',
    )
    return { ok: false, reason: '密码需包含字母' }
  }
  if (!/[0-9]/.test(password)) {
    log.debug(
      { event: 'password.policy.failed', reason: 'no_digit' },
      'password policy check failed',
    )
    return { ok: false, reason: '密码需包含数字' }
  }
  log.debug({ event: 'password.policy.done' }, 'password policy check passed')
  return { ok: true }
}

export async function hashPassword(plain: string): Promise<string> {
  const startedAt = Date.now()
  log.debug({ event: 'password.hash.start' }, 'password hash start')
  const hash = await bcrypt.hash(plain, ROUNDS)
  log.debug({ event: 'password.hash.done', ms: Date.now() - startedAt }, 'password hash done')
  return hash
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  const startedAt = Date.now()
  log.debug({ event: 'password.verify.start' }, 'password verify start')
  const ok = await bcrypt.compare(plain, hash)
  log.debug(
    { event: 'password.verify.done', ok, ms: Date.now() - startedAt },
    'password verify done',
  )
  return ok
}

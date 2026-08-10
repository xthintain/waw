// 密码策略与哈希（Q：用户设定"标准 8 位 + 基础复杂度"）。
// 单一职责：策略校验 + bcrypt 哈希/校验，不含业务流程。
import bcrypt from 'bcrypt'

const ROUNDS = 10

export interface PasswordPolicyResult {
  ok: boolean
  reason?: string
}

/** 标准 8 位 + 基础复杂度：≥8 字符、含字母、含数字。 */
export function validatePasswordPolicy(password: string): PasswordPolicyResult {
  if (password.length < 8) {
    return { ok: false, reason: '密码至少 8 位' }
  }
  if (!/[a-zA-Z]/.test(password)) {
    return { ok: false, reason: '密码需包含字母' }
  }
  if (!/[0-9]/.test(password)) {
    return { ok: false, reason: '密码需包含数字' }
  }
  return { ok: true }
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, ROUNDS)
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash)
}

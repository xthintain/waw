// 远端 agent 入驻令牌：共享密钥或签发短时 token（不落 API Key）。
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { Injectable } from '@nestjs/common'

export type RemoteAgentEnrollment = {
  token: string
  agentId: string
  expiresAt: number
}

function tokenEquals(a: string, b: string): boolean {
  const ah = createHash('sha256').update(a).digest()
  const bh = createHash('sha256').update(b).digest()
  return timingSafeEqual(ah, bh)
}

@Injectable()
export class RemoteAgentTokenService {
  private readonly issued = new Map<string, RemoteAgentEnrollment>()

  /** 共享密钥（环境变量）；有则任意 agentId 可用同一 token 入驻 */
  sharedToken(): string | undefined {
    const t = process.env.REMOTE_AGENT_SHARED_TOKEN?.trim()
    return t || undefined
  }

  issue(agentId: string, ttlSec = 86400): RemoteAgentEnrollment {
    const id = agentId.trim()
    if (!id) throw new Error('agentId required')
    const token = randomBytes(24).toString('hex')
    const enrollment: RemoteAgentEnrollment = {
      token,
      agentId: id,
      expiresAt: Date.now() + Math.max(60, ttlSec) * 1000,
    }
    this.issued.set(token, enrollment)
    return enrollment
  }

  /** 校验握手 token；成功返回 agentId（query 可提示，以 enrollment 为准） */
  verify(token: string, claimedAgentId?: string): { agentId: string } {
    const t = token.trim()
    if (!t) throw new Error('missing token')

    const shared = this.sharedToken()
    if (shared && tokenEquals(t, shared)) {
      const agentId = claimedAgentId?.trim()
      if (!agentId) throw new Error('agentId required with shared token')
      return { agentId }
    }

    const row = this.issued.get(t)
    if (!row) throw new Error('invalid token')
    if (row.expiresAt < Date.now()) {
      this.issued.delete(t)
      throw new Error('token expired')
    }
    if (claimedAgentId && claimedAgentId.trim() && claimedAgentId.trim() !== row.agentId) {
      throw new Error('agentId mismatch')
    }
    return { agentId: row.agentId }
  }
}

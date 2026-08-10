// AuthService 单测：用内存 UserRepository，不依赖真实 DB/Prisma。
// 覆盖：注册/登录/刷新成功路径、弱密码、重复注册、错误密码、邮箱格式、OAuth 未配置、access 校验。
import { describe, expect, it } from 'vitest'
import { AuthService, AuthError } from '../src/business/auth.service'
import {
  type CreateUserInput,
  type UserRepository,
  type UserRecord,
} from '../src/data/user.repository'

const TEST_SECRET = 'test-secret-with-enough-entropy-aaaaaaaaaaaaaa'
const TEST_CFG = {
  port: 3002,
  jwtSecret: TEST_SECRET,
  jwtAccessTtl: '15m',
  jwtRefreshTtl: '7d',
  databaseUrl: 'postgresql://x',
  oauthProviders: ['github'],
}

class InMemoryUsers implements UserRepository {
  private byId = new Map<string, UserRecord>()
  private byEmail = new Map<string, string>()

  async findByEmail(email: string): Promise<UserRecord | null> {
    return this.byId.get(this.byEmail.get(email) ?? '') ?? null
  }
  async findById(id: string): Promise<UserRecord | null> {
    return this.byId.get(id) ?? null
  }
  async create(input: CreateUserInput): Promise<UserRecord> {
    const now = new Date()
    const rec: UserRecord = {
      id: `u${this.byId.size + 1}`,
      ...input,
      refreshTokenHash: null,
      createdAt: now,
      updatedAt: now,
    }
    this.byId.set(rec.id, rec)
    this.byEmail.set(rec.email, rec.id)
    return rec
  }
  async updateRefreshTokenHash(id: string, hash: string | null): Promise<void> {
    const u = this.byId.get(id)
    if (u) this.byId.set(id, { ...u, refreshTokenHash: hash, updatedAt: new Date() })
  }
}

async function newService(): Promise<{ svc: AuthService; users: InMemoryUsers }> {
  const users = new InMemoryUsers()
  const svc = new AuthService(users, TEST_CFG)
  return { svc, users }
}

describe('AuthService', () => {
  it('注册成功并签发 access/refresh', async () => {
    const { svc } = await newService()
    const r = await svc.register('Alice@Example.com', 'password1')
    expect(r.userId).toMatch(/^u/)
    expect(r.email).toBe('alice@example.com') // 归一化为小写
    expect(r.accessToken.split('.')).toHaveLength(3)
    expect(r.refreshToken.split('.')).toHaveLength(3)
    expect(r.accessToken).not.toBe(r.refreshToken)
  })

  it('弱密码被拒', async () => {
    const { svc } = await newService()
    await expect(svc.register('a@b.com', 'short')).rejects.toMatchObject({ code: 'WEAK_PASSWORD' })
    await expect(svc.register('a@b.com', 'allletters')).rejects.toMatchObject({
      code: 'WEAK_PASSWORD',
    }) // 无数字
    await expect(svc.register('a@b.com', '12345678')).rejects.toMatchObject({
      code: 'WEAK_PASSWORD',
    }) // 无字母
  })

  it('重复注册被拒', async () => {
    const { svc } = await newService()
    await svc.register('dup@example.com', 'password1')
    await expect(svc.register('dup@example.com', 'password1')).rejects.toMatchObject({
      code: 'USER_EXISTS',
    })
  })

  it('登录成功', async () => {
    const { svc } = await newService()
    await svc.register('bob@example.com', 'password1')
    const r = await svc.localLogin('BOB@example.com', 'password1') // 大小写不敏感
    expect(r.email).toBe('bob@example.com')
  })

  it('错误密码失败（统一错误避免泄露账号）', async () => {
    const { svc } = await newService()
    await svc.register('eve@example.com', 'password1')
    await expect(svc.localLogin('eve@example.com', 'wrong-password')).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    })
    // 不存在的账号也返回相同错误
    await expect(svc.localLogin('ghost@example.com', 'password1')).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    })
  })

  it('邮箱格式校验', async () => {
    const { svc } = await newService()
    await expect(svc.register('not-an-email', 'password1')).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    })
  })

  it('refresh 轮换：新 token 与旧不同且旧 token 失效', async () => {
    const { svc } = await newService()
    const r1 = await svc.register('rot@example.com', 'password1')
    const r2 = await svc.refresh(r1.refreshToken)
    expect(r2.accessToken).not.toBe(r1.accessToken)
    expect(r2.refreshToken).not.toBe(r1.refreshToken)
    // 旧 refresh 哈希已被覆盖 → 旧 token 不再匹配
    await expect(svc.refresh(r1.refreshToken)).rejects.toMatchObject({ code: 'BAD_TOKEN' })
  })

  it('refresh 伪造 token 被拒', async () => {
    const { svc } = await newService()
    await expect(svc.refresh('not.a.jwt')).rejects.toMatchObject({ code: 'BAD_TOKEN' })
  })

  it('access token 校验返回身份', async () => {
    const { svc } = await newService()
    const r = await svc.register('verify@example.com', 'password1')
    const payload = svc.verifyAccess(r.accessToken)
    expect(payload.sub).toBe(r.userId)
    expect(payload.email).toBe('verify@example.com')
  })

  it('access token 校验拒绝 refresh 类型', async () => {
    const { svc } = await newService()
    const r = await svc.register('mixed@example.com', 'password1')
    expect(() => svc.verifyAccess(r.refreshToken)).toThrow(AuthError)
  })

  it('OAuth 未配置 provider 抛 OAUTH_UNCONFIGURED', async () => {
    const { svc } = await newService()
    await expect(svc.oauthLogin('google', 'code')).rejects.toMatchObject({
      code: 'OAUTH_UNCONFIGURED',
    })
  })

  it('OAuth 配置存在的 provider 仍提示策略待接入', async () => {
    const { svc } = await newService()
    await expect(svc.oauthLogin('github', 'code')).rejects.toMatchObject({
      code: 'OAUTH_UNCONFIGURED',
    })
  })
})

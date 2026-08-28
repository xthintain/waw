// 数据层：UserRepository 的 Prisma 实现。把 Prisma 模型映射为业务层 UserRecord。
import { Injectable, Optional } from '@nestjs/common'
import { PrismaClient } from '../../generated/prisma-auth-client'
import { type CreateUserInput, type UserRecord, type UserRepository } from './user.repository'
import { getPrismaClient } from './prisma-client'
import { layerLogger } from '../shared/logger'

const log = layerLogger('PrismaUserRepository', 'db', 'basic')

@Injectable()
export class PrismaUserRepository implements UserRepository {
  private readonly prisma: PrismaClient

  // 生产：从全局单例取；测试：传入 mock/fake PrismaClient。
  // @Optional() 告知 NestJS 无 PrismaClient provider 时跳过注入，回退到 getPrismaClient()。
  constructor(@Optional() prisma?: PrismaClient) {
    this.prisma = prisma ?? getPrismaClient()
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const startedAt = Date.now()
    log.debug({ event: 'user.findByEmail.start', email }, 'findByEmail start')
    try {
      const u = await this.prisma.user.findUnique({ where: { email } })
      log.debug({ event: 'user.findByEmail.done', email, found: !!u, ms: Date.now() - startedAt }, 'findByEmail done')
      return u ? toRecord(u) : null
    } catch (err) {
      log.error({ event: 'user.findByEmail.failed', email, err: err instanceof Error ? err.message : String(err) }, 'findByEmail failed')
      throw err
    }
  }

  async findById(id: string): Promise<UserRecord | null> {
    const startedAt = Date.now()
    log.debug({ event: 'user.findById.start', id }, 'findById start')
    try {
      const u = await this.prisma.user.findUnique({ where: { id } })
      log.debug({ event: 'user.findById.done', id, found: !!u, ms: Date.now() - startedAt }, 'findById done')
      return u ? toRecord(u) : null
    } catch (err) {
      log.error({ event: 'user.findById.failed', id, err: err instanceof Error ? err.message : String(err) }, 'findById failed')
      throw err
    }
  }

  async create(input: CreateUserInput): Promise<UserRecord> {
    const startedAt = Date.now()
    log.debug({ event: 'user.create.start', email: input.email }, 'create start')
    try {
      const u = await this.prisma.user.create({ data: input })
      log.debug({ event: 'user.create.done', id: u.id, email: u.email, ms: Date.now() - startedAt }, 'create done')
      return toRecord(u)
    } catch (err) {
      log.error({ event: 'user.create.failed', email: input.email, err: err instanceof Error ? err.message : String(err) }, 'create failed')
      throw err
    }
  }

  async updateRefreshTokenHash(id: string, hash: string | null): Promise<void> {
    const startedAt = Date.now()
    log.debug({ event: 'user.updateRefreshTokenHash.start', id }, 'updateRefreshTokenHash start')
    try {
      await this.prisma.user.update({ where: { id }, data: { refreshTokenHash: hash } })
      log.debug({ event: 'user.updateRefreshTokenHash.done', id, ms: Date.now() - startedAt }, 'updateRefreshTokenHash done')
    } catch (err) {
      log.error({ event: 'user.updateRefreshTokenHash.failed', id, err: err instanceof Error ? err.message : String(err) }, 'updateRefreshTokenHash failed')
      throw err
    }
  }
}

type PrismaUser = {
  id: string
  email: string
  passwordHash: string | null
  provider: string | null
  providerId: string | null
  refreshTokenHash: string | null
  createdAt: Date
  updatedAt: Date
}

function toRecord(u: PrismaUser): UserRecord {
  return {
    id: u.id,
    email: u.email,
    passwordHash: u.passwordHash,
    provider: u.provider,
    providerId: u.providerId,
    refreshTokenHash: u.refreshTokenHash,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  }
}

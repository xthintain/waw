// 数据层：UserRepository 的 Prisma 实现。把 Prisma 模型映射为业务层 UserRecord。
import { Injectable, Optional } from '@nestjs/common'
import { PrismaClient } from '../../generated/prisma-auth-client'
import { type CreateUserInput, type UserRecord, type UserRepository } from './user.repository'
import { getPrismaClient } from './prisma-client'

@Injectable()
export class PrismaUserRepository implements UserRepository {
  private readonly prisma: PrismaClient

  // 生产：从全局单例取；测试：传入 mock/fake PrismaClient。
  // @Optional() 告知 NestJS 无 PrismaClient provider 时跳过注入，回退到 getPrismaClient()。
  constructor(@Optional() prisma?: PrismaClient) {
    this.prisma = prisma ?? getPrismaClient()
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const u = await this.prisma.user.findUnique({ where: { email } })
    return u ? toRecord(u) : null
  }

  async findById(id: string): Promise<UserRecord | null> {
    const u = await this.prisma.user.findUnique({ where: { id } })
    return u ? toRecord(u) : null
  }

  async create(input: CreateUserInput): Promise<UserRecord> {
    const u = await this.prisma.user.create({ data: input })
    return toRecord(u)
  }

  async updateRefreshTokenHash(id: string, hash: string | null): Promise<void> {
    await this.prisma.user.update({ where: { id }, data: { refreshTokenHash: hash } })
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

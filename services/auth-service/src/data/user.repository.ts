// 数据层：User 仓库接口（Q9 数据层隔离业务决策）。
// 业务层依赖此接口，不直接依赖 PrismaClient —— 便于无 DB 单测与未来换库。

export interface UserRecord {
  id: string
  email: string
  passwordHash: string | null
  provider: string | null
  providerId: string | null
  refreshTokenHash: string | null
  createdAt: Date
  updatedAt: Date
}

export interface CreateUserInput {
  email: string
  passwordHash: string | null
  provider: string | null
  providerId: string | null
}

export interface UserRepository {
  findByEmail(email: string): Promise<UserRecord | null>
  findById(id: string): Promise<UserRecord | null>
  create(input: CreateUserInput): Promise<UserRecord>
  updateRefreshTokenHash(id: string, hash: string | null): Promise<void>
}

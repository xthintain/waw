import { Injectable, Optional } from '@nestjs/common'
// 必须用值导入：`import type` 会在编译期被擦除，导致 emitDecoratorMetadata 只写出
// `design:paramtypes = [Function]`，Nest 无法解析 PrismaService，@Optional 使 this.prisma 恒为
// undefined，run 指标（waw_session_runs）永远不落库。
import { PrismaService } from '@desktop/host/db/prisma.service'

@Injectable()
export class SessionRunService {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  startRun(input: {
    sessionId: string
    userId: string
    requestId: string
    contextLimit?: number
  }): void {
    if (!this.prisma) return
    void this.prisma.wawSessionRun
      .create({
        data: {
          sessionId: input.sessionId,
          userId: input.userId,
          requestId: input.requestId,
          contextLimit: input.contextLimit,
        },
      })
      .catch(() => undefined)
  }

  finishRun(input: {
    requestId: string
    durationMs: number
    contextTokensUsed?: number
    compressed?: boolean
    /** done = 正常完成/用户主动中断（灰）；interrupted = 意外中断（红） */
    outcome?: 'done' | 'interrupted'
  }): void {
    if (!this.prisma) return
    void this.prisma.wawSessionRun
      .updateMany({
        where: { requestId: input.requestId },
        data: {
          endedAt: new Date(),
          durationMs: input.durationMs,
          contextTokensUsed: input.contextTokensUsed,
          compressed: input.compressed ?? false,
          outcome: input.outcome ?? 'done',
        },
      })
      .catch(() => undefined)
  }

  /**
   * 该用户「最近窗口内（since 之后）已结束 run」的每个会话最近一次结局（endedAt 最近者优先）。
   * 状态点策略：只对最近对话过的会话展示；超出窗口的会话不返回结局 → 前端不显示状态点。
   */
  async recentOutcomes(userId: string, since: Date): Promise<Map<string, 'done' | 'interrupted'>> {
    const out = new Map<string, 'done' | 'interrupted'>()
    if (!this.prisma) return out
    try {
      const rows = await this.prisma.wawSessionRun.findMany({
        where: { userId, endedAt: { gte: since }, outcome: { not: null } },
        orderBy: [{ endedAt: 'desc' }, { startedAt: 'desc' }],
        select: { sessionId: true, outcome: true },
        take: 200,
      })
      for (const r of rows) {
        if (out.has(r.sessionId)) continue
        out.set(r.sessionId, r.outcome as 'done' | 'interrupted')
      }
    } catch {
      // 查询失败退化为空 map（前端按本地记录降级）
    }
    return out
  }
}

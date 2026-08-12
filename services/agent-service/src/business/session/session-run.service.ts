import { Injectable, Optional } from '@nestjs/common'
import type { PrismaService } from '../../db/prisma.service'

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
        },
      })
      .catch(() => undefined)
  }
}

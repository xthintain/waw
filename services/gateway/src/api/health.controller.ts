import { Controller, Get, Req } from '@nestjs/common'
import { type FastifyRequest } from 'fastify'
import { Public } from '../shared/public.decorator'

// 健康检查 + 示范 request id 贯穿响应（Fastify 自带 req.id）。@Public 绕过 JWT 守卫。
@Public()
@Controller('health')
export class HealthController {
  @Get()
  health(@Req() req: FastifyRequest): { status: string; requestId: string; service: string } {
    return { status: 'ok', requestId: String(req.id ?? 'unknown'), service: 'gateway' }
  }
}

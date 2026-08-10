import { Controller, Get, Req } from '@nestjs/common'
import { type FastifyRequest } from 'fastify'

@Controller('health')
export class HealthController {
  @Get()
  health(@Req() req: FastifyRequest): { status: string; requestId: string; service: string } {
    return { status: 'ok', requestId: String(req.id ?? 'unknown'), service: 'agent-service' }
  }
}

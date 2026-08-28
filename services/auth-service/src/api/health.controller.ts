import { Controller, Get, Req } from '@nestjs/common'
import { type FastifyRequest } from 'fastify'
import { layerLogger } from '../shared/logger'

const log = layerLogger('HealthController', 'sys', 'basic')

@Controller('health')
export class HealthController {
  @Get()
  health(@Req() req: FastifyRequest): { status: string; requestId: string; service: string } {
    const requestId = String(req.id ?? 'unknown')
    log.info({ event: 'health.check.done', requestId }, 'health check')
    return { status: 'ok', requestId, service: 'auth-service' }
  }
}

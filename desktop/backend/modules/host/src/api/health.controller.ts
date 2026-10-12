import { Controller, Get, Req } from '@nestjs/common'
import { type FastifyRequest } from 'fastify'
import { Public } from '@desktop/shared/public.decorator'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('health.controller', 'sys', 'basic')

@Controller('health')
export class HealthController {
  @Public()
  @Get()
  health(@Req() req: FastifyRequest): { status: string; requestId: string; service: string } {
    const requestId = String(req.id ?? 'unknown')
    log.debug({ requestId, event: 'health.check' }, 'health check')
    return { status: 'ok', requestId, service: 'agent-service' }
  }
}

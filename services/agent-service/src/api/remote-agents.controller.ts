import { Body, Controller, Get, Inject, Post, BadRequestException } from '@nestjs/common'
import { RemoteAgentHub } from '../business/remote/remote-agent-hub'
import { RemoteAgentTokenService } from '../business/remote/remote-agent-token.service'

@Controller('remote-agents')
export class RemoteAgentsController {
  constructor(
    @Inject(RemoteAgentHub) private readonly hub: RemoteAgentHub,
    @Inject(RemoteAgentTokenService) private readonly tokens: RemoteAgentTokenService,
  ) {}

  @Get('online')
  online() {
    return { agents: this.hub.listOnline() }
  }

  @Post('tokens')
  issueToken(@Body() body: { agentId?: string; ttlSec?: number }) {
    const agentId = String(body?.agentId ?? '').trim()
    if (!agentId) throw new BadRequestException('agentId required')
    try {
      const enrollment = this.tokens.issue(agentId, body?.ttlSec)
      return {
        agentId: enrollment.agentId,
        token: enrollment.token,
        expiresAt: new Date(enrollment.expiresAt).toISOString(),
        dialHint:
          'waw-remote-agent --workspace <path> --token <token> --agent-id <agentId> --dial-ws ws://<host>:3001/remote-agent',
      }
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : String(e))
    }
  }
}

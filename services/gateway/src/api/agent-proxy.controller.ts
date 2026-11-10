// agent-service 目录代理：/api/agents|/sessions|/tools → agent-service（JWT 由 gateway 守卫校验）。
import { createHash } from 'node:crypto'
import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { ProxyService } from '../business/proxy.service'
import type { GatewayConfig } from '../config/config'
import { layerLogger } from '../shared/logger'

const log = layerLogger('agent-proxy', 'http')

function treeRootId(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined
  const root = (body as { root?: unknown }).root
  if (typeof root !== 'string' || !root.trim()) return undefined
  return createHash('sha256').update(root.trim()).digest('hex').slice(0, 12)
}

@Controller('api')
export class AgentProxyController {
  constructor(
    private readonly proxy: ProxyService,
    @Inject('GatewayConfig') private readonly cfg: GatewayConfig,
  ) {}

  @Get('agents')
  listAgents(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/agents', 'GET')
  }

  @Get('sessions/running')
  sessionsRunning(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/sessions/running', 'GET')
  }

  @Get('sessions/:id/context')
  sessionContext(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/sessions/${encodeURIComponent(id)}/context`, 'GET')
  }

  /** `/loop` 面板：本会话的定时任务（`cmd::scheduler` 的内存登记表）。 */
  @Get('sessions/:id/schedules')
  sessionSchedules(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/sessions/${encodeURIComponent(id)}/schedules`, 'GET')
  }

  @Delete('sessions/:id/schedules/:jobId')
  cancelSessionSchedule(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Param('jobId') jobId: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(
      req,
      `/sessions/${encodeURIComponent(id)}/schedules/${encodeURIComponent(jobId)}`,
      'DELETE',
    )
  }

  @Get('sessions')
  listSessions(
    @Req() req: FastifyRequest,
    @Query('includeArchived') includeArchived?: string,
  ): Promise<{ status: number; body: unknown }> {
    const q = includeArchived ? `?includeArchived=${encodeURIComponent(includeArchived)}` : ''
    return this.forward(req, `/sessions${q}`, 'GET')
  }

  @Post('sessions')
  createSession(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/sessions', 'POST', body)
  }

  @Patch('sessions/:id')
  patchSession(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/sessions/${encodeURIComponent(id)}`, 'PATCH', body)
  }

  @Post('sessions/:id/archive')
  archiveSession(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/sessions/${encodeURIComponent(id)}/archive`, 'POST')
  }

  @Post('sessions/:id/unarchive')
  unarchiveSession(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/sessions/${encodeURIComponent(id)}/unarchive`, 'POST')
  }

  @Delete('sessions/:id')
  deleteSession(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/sessions/${encodeURIComponent(id)}`, 'DELETE')
  }

  @Delete('sessions')
  clearSessions(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/sessions', 'DELETE')
  }

  @Get('tools')
  listTools(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tools', 'GET')
  }

  @Get('plugin-hub')
  listPluginHub(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub', 'GET')
  }

  @Post('plugin-hub/resolve-ref')
  resolvePluginRef(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/resolve-ref', 'POST', body)
  }

  @Post('plugin-hub/search-ref')
  searchPluginRef(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/search-ref', 'POST', body)
  }

  @Post('plugin-hub/market/search')
  searchPluginMarket(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/market/search', 'POST', body)
  }

  @Post('plugin-hub/resolve-github')
  resolveGithubPlugin(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/resolve-github', 'POST', body)
  }

  @Post('plugin-hub/install-github')
  installGithubPlugin(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/install-github', 'POST', body)
  }

  @Post('plugin-hub/resolve-clawhub')
  resolveClawhubPlugin(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/resolve-clawhub', 'POST', body)
  }

  @Post('plugin-hub/install-clawhub')
  installClawhubPlugin(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/install-clawhub', 'POST', body)
  }

  @Post('plugin-hub/install-ref')
  installPluginRef(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/install-ref', 'POST', body)
  }

  @Post('plugin-hub/install-host-dir')
  installHostDir(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/install-host-dir', 'POST', body)
  }

  @Post('plugin-hub/agent/install')
  agentInstallPlugin(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/agent/install', 'POST', body)
  }

  @Post('plugin-hub/reload')
  reloadPluginHub(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/reload', 'POST')
  }

  @Post('plugin-hub/refresh-slots')
  refreshPluginSlots(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/refresh-slots', 'POST')
  }

  @Post('plugin-hub/:id/reload')
  reloadPluginHubOne(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/plugin-hub/${encodeURIComponent(id)}/reload`, 'POST')
  }

  @Get('plugin-hub/:id')
  getPluginHub(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/plugin-hub/${encodeURIComponent(id)}`, 'GET')
  }

  @Post('plugin-hub')
  installPluginHub(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub', 'POST', body)
  }

  @Put('plugin-hub/:id')
  updatePluginHub(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/plugin-hub/${encodeURIComponent(id)}`, 'PUT', body)
  }

  @Delete('plugin-hub/:id')
  deletePluginHub(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/plugin-hub/${encodeURIComponent(id)}`, 'DELETE')
  }

  @Get('llm-hub/presets')
  listLlmPresets(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/llm-hub/presets', 'GET')
  }

  @Get('llm-hub')
  listLlmHub(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/llm-hub', 'GET')
  }

  @Post('llm-hub/from-preset')
  installLlmFromPreset(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/llm-hub/from-preset', 'POST', body)
  }

  @Post('llm-hub/providers')
  installLlmProvider(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/llm-hub/providers', 'POST', body)
  }

  @Put('llm-hub/providers/:id')
  updateLlmProvider(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/providers/${encodeURIComponent(id)}`, 'PUT', body)
  }

  @Delete('llm-hub/providers/:id')
  deleteLlmProvider(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/providers/${encodeURIComponent(id)}`, 'DELETE')
  }

  @Post('llm-hub/models')
  addLlmModel(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/llm-hub/models', 'POST', body)
  }

  @Put('llm-hub/models/:id')
  updateLlmModel(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/models/${encodeURIComponent(id)}`, 'PUT', body)
  }

  @Post('llm-hub/models/:id/activate')
  activateLlmModel(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/models/${encodeURIComponent(id)}/activate`, 'POST')
  }

  @Delete('llm-hub/models/:id')
  deleteLlmModel(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/models/${encodeURIComponent(id)}`, 'DELETE')
  }

  @Post('llm-hub/models/probe-chat')
  probeAllLlmModelsChat(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/llm-hub/models/probe-chat', 'POST')
  }

  @Post('llm-hub/models/:id/probe-chat')
  probeLlmModelChat(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/models/${encodeURIComponent(id)}/probe-chat`, 'POST')
  }

  @Post('llm-hub/providers/:id/models/remote')
  probeLlmProviderModels(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/providers/${encodeURIComponent(id)}/models/remote`, 'POST')
  }

  @Post('llm-hub/providers/:id/health')
  probeLlmProviderHealth(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/providers/${encodeURIComponent(id)}/health`, 'POST')
  }

  @Post('llm-hub/probe')
  probeLlmConnection(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/llm-hub/probe', 'POST', body)
  }

  @Get('settings')
  getSettings(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/settings', 'GET')
  }

  @Put('settings')
  putSettings(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/settings', 'PUT', body)
  }

  // —— 工程树（bdy-core）代理：/api/tree/* → agent-service /tree/*
  @Post('tree/init')
  treeInit(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/init', 'POST', body)
  }

  @Post('tree/status')
  treeStatus(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/status', 'POST', body)
  }

  @Post('tree/add')
  treeAdd(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/add', 'POST', body)
  }

  @Post('tree/snapshot')
  treeSnapshot(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/snapshot', 'POST', body)
  }

  @Post('tree/list')
  treeList(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/list', 'POST', body)
  }

  @Post('tree/timeline-status')
  treeTimelineStatus(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/timeline-status', 'POST', body)
  }

  @Post('tree/switch')
  treeSwitch(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/switch', 'POST', body)
  }

  @Post('tree/checkout')
  treeCheckout(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/checkout', 'POST', body)
  }

  @Post('tree/netdisk/status')
  treeNetdiskStatus(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/netdisk/status', 'POST', body)
  }

  @Post('tree/netdisk/audit')
  treeNetdiskAudit(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/netdisk/audit', 'POST', body)
  }

  @Post('tree/netdisk/auth/begin')
  treeNetdiskAuthBegin(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/netdisk/auth/begin', 'POST', body)
  }

  @Post('tree/netdisk/auth/poll')
  treeNetdiskAuthPoll(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/netdisk/auth/poll', 'POST', body)
  }

  @Post('tree/netdisk/auth/import')
  treeNetdiskAuthImport(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/netdisk/auth/import', 'POST', body)
  }

  @Post('tree/netdisk/sync')
  treeNetdiskSync(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/netdisk/sync', 'POST', body)
  }

  @Get('workspaces')
  listWorkspaces(
    @Req() req: FastifyRequest,
    @Query('includeArchived') includeArchived?: string,
  ): Promise<{ status: number; body: unknown }> {
    const q = includeArchived ? `?includeArchived=${encodeURIComponent(includeArchived)}` : ''
    return this.forward(req, `/workspaces${q}`, 'GET')
  }

  @Post('workspaces')
  createWorkspace(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/workspaces', 'POST', body)
  }

  /** 须在 workspaces/:id 之前，否则 browse 会被当成 id */
  @Get('workspaces/browse')
  browseWorkspaces(
    @Req() req: FastifyRequest,
    @Query('path') path?: string,
  ): Promise<{ status: number; body: unknown }> {
    const q = path != null && path !== '' ? `?path=${encodeURIComponent(path)}` : ''
    return this.forward(req, `/workspaces/browse${q}`, 'GET')
  }

  @Post('workspaces/directories')
  createWorkspaceDirectory(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/workspaces/directories', 'POST', body)
  }

  @Get('workspaces/:id')
  getWorkspace(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workspaces/${encodeURIComponent(id)}`, 'GET')
  }

  @Patch('workspaces/:id')
  updateWorkspace(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workspaces/${encodeURIComponent(id)}`, 'PATCH', body)
  }

  @Delete('workspaces/:id')
  removeWorkspace(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workspaces/${encodeURIComponent(id)}`, 'DELETE')
  }

  @Post('workspaces/:id/sessions')
  createWorkspaceSession(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workspaces/${encodeURIComponent(id)}/sessions`, 'POST', body)
  }

  @Get('remote-targets')
  listRemoteTargets(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/remote-targets', 'GET')
  }

  @Post('remote-targets')
  createRemoteTarget(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/remote-targets', 'POST', body)
  }

  @Patch('remote-targets/:id')
  updateRemoteTarget(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/remote-targets/${encodeURIComponent(id)}`, 'PATCH', body)
  }

  @Delete('remote-targets/:id')
  removeRemoteTarget(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/remote-targets/${encodeURIComponent(id)}`, 'DELETE')
  }

  @Post('remote-targets/:id/test')
  testRemoteTarget(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/remote-targets/${encodeURIComponent(id)}/test`, 'POST')
  }

  @Post('remote-targets/:id/disconnect')
  disconnectRemoteTarget(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/remote-targets/${encodeURIComponent(id)}/disconnect`, 'POST')
  }

  @Get('remote-agents/online')
  listOnlineRemoteAgents(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/remote-agents/online', 'GET')
  }

  @Post('remote-agents/tokens')
  issueRemoteAgentToken(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/remote-agents/tokens', 'POST', body)
  }

  @Post('workflows/validate')
  validateWorkflow(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/workflows/validate', 'POST', body)
  }

  @Get('workflows/object_info')
  workflowObjectInfo(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/workflows/object_info', 'GET')
  }

  @Get('workflows/object_info/:classType')
  workflowObjectInfoOne(
    @Req() req: FastifyRequest,
    @Param('classType') classType: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/object_info/${encodeURIComponent(classType)}`, 'GET')
  }

  @Post('workflows/runs')
  createWorkflowRun(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/workflows/runs', 'POST', body)
  }

  @Get('workflows/runs')
  listWorkflowRuns(
    @Req() req: FastifyRequest,
    @Query('limit') limit?: string,
    @Query('sessionId') sessionId?: string,
  ): Promise<{ status: number; body: unknown }> {
    const q = new URLSearchParams()
    if (limit) q.set('limit', limit)
    if (sessionId) q.set('sessionId', sessionId)
    const qs = q.toString()
    return this.forward(req, `/workflows/runs${qs ? `?${qs}` : ''}`, 'GET')
  }

  @Get('workflows/runs/:id')
  getWorkflowRun(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/runs/${encodeURIComponent(id)}`, 'GET')
  }

  @Get('workflows/runs/:id/detail')
  getWorkflowRunDetail(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/runs/${encodeURIComponent(id)}/detail`, 'GET')
  }

  @Post('workflows/runs/:id/cancel')
  cancelWorkflowRun(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/runs/${encodeURIComponent(id)}/cancel`, 'POST')
  }

  @Get('workflows/templates')
  listWorkflowTemplates(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/workflows/templates', 'GET')
  }

  @Post('workflows/templates')
  createWorkflowTemplate(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/workflows/templates', 'POST', body)
  }

  @Post('workflows/templates/:id/launch')
  launchWorkflowTemplate(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/templates/${encodeURIComponent(id)}/launch`, 'POST')
  }

  @Get('workflows/templates/:id')
  getWorkflowTemplate(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/templates/${encodeURIComponent(id)}`, 'GET')
  }

  @Patch('workflows/templates/:id')
  updateWorkflowTemplate(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/templates/${encodeURIComponent(id)}`, 'PATCH', body)
  }

  @Delete('workflows/templates/:id')
  deleteWorkflowTemplate(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/templates/${encodeURIComponent(id)}`, 'DELETE')
  }

  private async forward(
    req: FastifyRequest,
    path: string,
    method: string,
    body?: unknown,
  ): Promise<{ status: number; body: unknown }> {
    const requestId = (req.headers['x-request-id'] as string | undefined) ?? req.id
    const started = Date.now()
    const isTree = path.startsWith('/tree/')
    const rootId = isTree ? treeRootId(body) : undefined
    log.info({ requestId, method, path, event: 'agent.proxy.start' }, 'forward to agent-service')
    if (isTree) {
      log.info(
        {
          requestId,
          method,
          treeMethod: path.slice('/tree/'.length),
          rootId,
          event: 'tree.proxy.start',
        },
        'tree proxy start',
      )
    }
    try {
      const result = await this.proxy.forward(this.cfg.agentServiceUrl, path, method, body, {
        authorization: req.headers.authorization,
        'x-request-id': requestId,
      })
      const ms = Date.now() - started
      log.info(
        {
          requestId,
          method,
          path,
          status: result.status,
          ms,
          event: 'agent.proxy.done',
        },
        'forward to agent-service done',
      )
      if (isTree) {
        log.info(
          {
            requestId,
            method,
            treeMethod: path.slice('/tree/'.length),
            rootId,
            status: result.status,
            ms,
            event: 'tree.proxy.done',
          },
          'tree proxy done',
        )
      }
      return result
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      const ms = Date.now() - started
      log.error(
        {
          requestId,
          method,
          path,
          err: error,
          ms,
          event: 'agent.proxy.failed',
        },
        'forward to agent-service failed',
      )
      if (isTree) {
        log.error(
          {
            requestId,
            method,
            treeMethod: path.slice('/tree/'.length),
            rootId,
            error,
            ms,
            event: 'tree.proxy.failed',
          },
          'tree proxy failed',
        )
      }
      throw err
    }
  }
}

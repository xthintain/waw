// 插件 Hub HTTP：工具信息 / 配置 / 安装 / 删除（MCP + Skill + Plugin 聚合）。
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  Inject,
  Param,
  Post,
  Put,
} from '@nestjs/common'
import type {
  AgentInstallPluginRequest,
  InstallPluginRefRequest,
  InstallPluginRequest,
  ImportPluginsRequest,
  ImportPluginsResult,
  InstallClawhubRequest,
  InstallGithubRequest,
  MarketSearchRequest,
  MarketSearchResult,
  PluginHubEntry,
  ResolveClawhubRefRequest,
  ResolveClawhubRefResult,
  ResolveGithubRefRequest,
  ResolveGithubRefResult,
  ResolvePluginRefResult,
  SearchPluginRefRequest,
  SearchPluginRefResult,
  UpdatePluginRequest,
} from '@desktop/shared-types'
import { PluginHubService } from '@desktop/plugin/hub/plugin-hub.service'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('plugin-hub-controller', 'plugin', 'basic')

@Controller('plugin-hub')
export class PluginHubController {
  constructor(@Inject(PluginHubService) private readonly hub: PluginHubService) {}

  @Get()
  list(): PluginHubEntry[] {
    const entries = this.hub.list()
    log.debug({ count: entries.length }, 'plugin hub list')
    return entries
  }

  /** npm ref 解析预览（不安装） */
  @Post('resolve-ref')
  resolveRef(@Body() body: InstallPluginRefRequest): ResolvePluginRefResult {
    return this.wrapSync(() => this.hub.resolveRef(body.ref, body.version))
  }

  /** npm 模糊搜索相似插件 */
  @Post('search-ref')
  searchRef(@Body() body: SearchPluginRefRequest): Promise<SearchPluginRefResult> {
    return this.wrap(() => this.hub.searchRef(body.q, body.limit))
  }

  /**
   * 市场聚合搜索：npm / GitHub / 官方 MCP Registry / ClawHub。
   * 单源失败不影响其它源，错误随 errors 返回。
   */
  @Post('market/search')
  searchMarket(@Body() body: MarketSearchRequest): Promise<MarketSearchResult> {
    return this.wrap(() => this.hub.searchMarket(body))
  }

  /** GitHub 书安装预览（仓库元数据 / SKILL.md 候选 / 子目录） */
  @Post('resolve-github')
  resolveGithub(@Body() body: ResolveGithubRefRequest): Promise<ResolveGithubRefResult> {
    return this.wrap(() => this.hub.resolveGithub(body))
  }

  /** GitHub tarball 一键安装（skill / plugin 书） */
  @Post('install-github')
  installGithub(@Body() body: InstallGithubRequest): Promise<PluginHubEntry> {
    log.info({ ref: body.ref, subdir: body.subdir }, 'plugin hub install-github')
    return this.wrap(() => this.hub.installGithub(body))
  }

  /** ClawHub skill 安装预览（ZIP 文件清单 / SKILL.md 摘要 / 官方元数据） */
  @Post('resolve-clawhub')
  resolveClawhub(@Body() body: ResolveClawhubRefRequest): Promise<ResolveClawhubRefResult> {
    return this.wrap(() => this.hub.resolveClawhub(body))
  }

  /** ClawHub ZIP 一键安装（skill 书） */
  @Post('install-clawhub')
  installClawhub(@Body() body: InstallClawhubRequest): Promise<PluginHubEntry> {
    log.info({ ref: body.ref, version: body.version }, 'plugin hub install-clawhub')
    return this.wrap(() => this.hub.installClawhub(body))
  }

  /** UI：npm 包名一键安装 */
  @Post('install-ref')
  installRef(@Body() body: InstallPluginRefRequest): Promise<PluginHubEntry> {
    log.info({ ref: body.ref }, 'plugin hub install-ref')
    return this.wrap(() => this.hub.installFromRef(body))
  }

  /** 模型/agent 自主安装插件的预设接口 */
  @Post('agent/install')
  agentInstall(@Body() body: AgentInstallPluginRequest): Promise<PluginHubEntry> {
    log.info({ ref: body.ref }, 'plugin hub agent install')
    return this.wrap(() => this.hub.agentInstall(body))
  }

  /** Claude / Codex MCP 配置导入（stdio）；须在 :id 路由之前 */

  /** 以宿主目录为单位整体复制为"书"（skill 书籍化） */
  @Post('install-host-dir')
  installHostDir(
    @Body() body: { name: string; sourcePath: string; description?: string },
  ): Promise<PluginHubEntry> {
    return this.wrap(() => this.hub.installHostDir(body))
  }

  @Post('import')
  importConfig(@Body() body: ImportPluginsRequest): Promise<ImportPluginsResult> {
    return this.wrap(() => this.hub.importFromConfig(body))
  }

  /** 重新加载全部插件（MCP 重连） */
  @Post('reload')
  reloadAll(): Promise<PluginHubEntry[]> {
    return this.wrap(() => this.hub.reloadAll())
  }

  /**
   * 检查已安装插件配置，不拉起进程（WebUI 打开时调用）。
   * 对模型广告面仍由 brief 目录 + search_tools / load_tools 决定。
   */
  @Post('refresh-slots')
  refreshSlots(): Promise<PluginHubEntry[]> {
    return this.wrap(() => this.hub.refreshSlotsByUsage('webui'))
  }

  /** 重新加载单个插件 */
  @Post(':id/reload')
  reloadOne(@Param('id') id: string): Promise<PluginHubEntry> {
    return this.wrap(() => this.hub.reloadOne(id))
  }

  @Get(':id')
  get(@Param('id') id: string): PluginHubEntry {
    const entry = this.hub.get(id)
    if (!entry) throw new HttpException('plugin not found', 404)
    return entry
  }

  @Post()
  install(@Body() body: InstallPluginRequest): Promise<PluginHubEntry> {
    log.info({ name: body.name, kind: body.kind }, 'plugin hub install')
    return this.wrap(() => this.hub.install(body))
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() body: UpdatePluginRequest): Promise<PluginHubEntry> {
    return this.wrap(() => this.hub.update(id, body))
  }

  @Delete(':id')
  remove(@Param('id') id: string): Promise<{ ok: true }> {
    log.info({ id }, 'plugin hub remove')
    return this.wrap(async () => {
      await this.hub.remove(id)
      return { ok: true as const }
    })
  }

  private wrapSync<T>(fn: () => T): T {
    try {
      return fn()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.error({ err: msg }, 'plugin hub request failed')
      throw new HttpException(msg, 400)
    }
  }

  private async wrap<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('not found')) throw new HttpException(msg, 404)
      if (
        msg.includes('readonly') ||
        msg.includes('cannot be removed') ||
        msg.includes('env-configured')
      ) {
        throw new HttpException(msg, 403)
      }
      log.error({ err: msg }, 'plugin hub request failed')
      throw new HttpException(msg, 400)
    }
  }
}

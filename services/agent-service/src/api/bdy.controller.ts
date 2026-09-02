// 工程树 HTTP API：/api/tree/* → BdyCoreService（bdy-core stdio RPC）。
// 提供：init/status/add/snapshot/list/timeline-status。
import { BadRequestException, Body, Controller, Inject, Post } from '@nestjs/common'
import { BdyCoreService } from '../business/bdy/bdy-core.service'
@Controller('tree')
export class BdyController {
  constructor(@Inject(BdyCoreService) private readonly core: BdyCoreService) {}

  private async rpc(method: string, body: unknown): Promise<unknown> {
    const resp = await this.core.call(method, body ?? {})
    if (!resp.ok) {
      throw new BadRequestException(resp.error || `bdy-core ${method} failed`)
    }
    return resp.result
  }

  @Post('init')
  init(@Body() body: { root: string; remoteRoot?: string }): Promise<unknown> {
    return this.rpc('tree.init', body)
  }

  @Post('status')
  status(@Body() body: { root: string }): Promise<unknown> {
    return this.rpc('tree.status', body)
  }

  @Post('add')
  add(@Body() body: { root: string; paths?: string[] }): Promise<unknown> {
    return this.rpc('tree.add', body)
  }

  @Post('snapshot')
  snapshot(@Body() body: { root: string; message: string; archive?: boolean }): Promise<unknown> {
    return this.rpc('tree.snapshot', body)
  }

  @Post('list')
  list(@Body() body: { root: string }): Promise<unknown> {
    return this.rpc('tree.list', body)
  }

  @Post('timeline-status')
  timelineStatus(@Body() body: { root: string }): Promise<unknown> {
    return this.rpc('timeline.status', body)
  }
}

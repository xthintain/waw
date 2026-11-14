// 展示预览：JWT 拉取 ui::present 暂存的文件字节。
import { createReadStream, existsSync, statSync } from 'node:fs'
import { Controller, Get, NotFoundException, Param, Req, Res } from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { presentArtifactStore } from '../business/tools/builtin/present-artifact.store'
import { logPresentAudit } from '../business/tools/builtin/present-audit'
import { isPathInsideAnyRoot } from '../business/workspaces/resolve-execution-roots'
import { layerLogger } from '../shared/logger'

const log = layerLogger('present-controller', 'tool', 'basic')

@Controller('present')
export class PresentController {
  @Get(':callId/:itemId')
  get(
    @Req() req: FastifyRequest,
    @Param('callId') callId: string,
    @Param('itemId') itemId: string,
    @Res({ passthrough: false }) reply: FastifyReply,
  ): void {
    const userId = req.user?.sub
    if (!userId) throw new NotFoundException('present preview not found')
    const art = presentArtifactStore.get(userId, callId, itemId)
    if (!art) {
      log.debug({ userId, callId, itemId, event: 'present.preview.miss' }, 'present preview miss')
      throw new NotFoundException('present preview not found')
    }
    if (art.source === 'path') {
      if (!isPathInsideAnyRoot(art.roots, art.absPath) || !existsSync(art.absPath)) {
        throw new NotFoundException('present preview not found')
      }
      try {
        if (!statSync(art.absPath).isFile()) throw new Error('not a file')
      } catch {
        throw new NotFoundException('present preview not found')
      }
    }
    const requestId =
      (req.headers['x-request-id'] as string | undefined) ??
      (typeof req.id === 'string' ? req.id : undefined)
    logPresentAudit('present.previewed', {
      requestId: requestId ?? art.requestId,
      sessionId: art.sessionId,
      userId: art.userId,
      viewerUserId: userId,
      callId,
      itemId,
      surface: 'present_preview_http',
      items: [
        {
          itemId,
          itemKind: art.itemKind,
          origin: art.origin,
          relPath: art.relPath,
          absPath: art.source === 'path' ? art.absPath : undefined,
          url: art.url,
          contentSha256: art.contentSha256,
          mime: art.mime,
          filename: art.filename,
          size: art.source === 'path' ? art.size : art.body.length,
        },
      ],
    })
    reply.header('content-type', art.mime)
    reply.header('content-disposition', `inline; filename="${encodeURIComponent(art.filename)}"`)
    reply.header('cache-control', 'private, max-age=60')
    if (art.source === 'path') {
      return void reply.send(createReadStream(art.absPath))
    }
    void reply.send(art.body)
  }
}

// 上传 HTTP API：init / 直传·分块 PUT / complete / 下载（JWT 保护）。
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Req,
  Res,
} from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type {
  UploadCompleteRequest,
  UploadInitRequest,
  UploadInitResponse,
  UploadPartUrlResponse,
  Attachment,
} from '@waw/shared-types'
import { UploadService } from '../business/upload.service'
import { UploadPolicyError } from '../business/upload-policy'
import { layerLogger } from '../shared/logger'

const log = layerLogger('upload', 'http')

@Controller('api/uploads')
export class UploadController {
  constructor(@Inject(UploadService) private readonly uploads: UploadService) {}

  @Post('init')
  @HttpCode(200)
  init(@Req() req: FastifyRequest, @Body() body: UploadInitRequest): UploadInitResponse {
    const requestId = reqId(req)
    log.info({ requestId, event: 'upload.init.start' }, 'upload init start')
    try {
      return this.uploads.init(req.user!.sub, body)
    } catch (err) {
      log.warn(
        { requestId, err: errMessage(err), event: 'upload.init.failed' },
        'upload init failed',
      )
      throw mapError(err)
    }
  }

  @Get(':id/parts/:n')
  partUrl(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Param('n', ParseIntPipe) n: number,
  ): UploadPartUrlResponse {
    const requestId = reqId(req)
    log.info({ requestId, id, n, event: 'upload.partUrl.start' }, 'upload partUrl start')
    try {
      return this.uploads.partUrl(req.user!.sub, id, n)
    } catch (err) {
      log.warn(
        { requestId, id, n, err: errMessage(err), event: 'upload.partUrl.failed' },
        'upload partUrl failed',
      )
      throw mapError(err)
    }
  }

  @Put(':id/content')
  @HttpCode(204)
  async putContent(@Req() req: FastifyRequest, @Param('id') id: string): Promise<void> {
    const requestId = reqId(req)
    log.info({ requestId, id, event: 'upload.putContent.start' }, 'upload putContent start')
    try {
      const buf = await readBody(req)
      await this.uploads.putDirect(req.user!.sub, id, buf, req.headers['content-type'])
    } catch (err) {
      log.warn(
        { requestId, id, err: errMessage(err), event: 'upload.putContent.failed' },
        'upload putContent failed',
      )
      throw mapError(err)
    }
  }

  @Put(':id/parts/:n')
  @HttpCode(204)
  async putPart(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Param('n', ParseIntPipe) n: number,
  ): Promise<void> {
    const requestId = reqId(req)
    log.info({ requestId, id, n, event: 'upload.putPart.start' }, 'upload putPart start')
    try {
      const buf = await readBody(req)
      await this.uploads.putPart(req.user!.sub, id, n, buf)
    } catch (err) {
      log.warn(
        { requestId, id, n, err: errMessage(err), event: 'upload.putPart.failed' },
        'upload putPart failed',
      )
      throw mapError(err)
    }
  }

  @Post(':id/complete')
  @HttpCode(200)
  async complete(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: UploadCompleteRequest,
  ): Promise<Attachment> {
    const requestId = reqId(req)
    log.info({ requestId, id, event: 'upload.complete.start' }, 'upload complete start')
    try {
      return await this.uploads.complete(req.user!.sub, id, body ?? {})
    } catch (err) {
      log.warn(
        { requestId, id, err: errMessage(err), event: 'upload.complete.failed' },
        'upload complete failed',
      )
      throw mapError(err)
    }
  }

  @Get(':id')
  async get(@Req() req: FastifyRequest, @Param('id') id: string): Promise<Attachment> {
    const requestId = reqId(req)
    log.info({ requestId, id, event: 'upload.get.start' }, 'upload get start')
    try {
      return await this.uploads.get(req.user!.sub, id)
    } catch (err) {
      log.warn(
        { requestId, id, err: errMessage(err), event: 'upload.get.failed' },
        'upload get failed',
      )
      throw mapError(err)
    }
  }

  @Get(':id/content')
  async content(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Res({ passthrough: false }) reply: FastifyReply,
  ): Promise<void> {
    const requestId = reqId(req)
    log.info({ requestId, id, event: 'upload.content.start' }, 'upload content start')
    try {
      const { stream, attachment } = await this.uploads.openStream(req.user!.sub, id)
      reply.header('content-type', attachment.contentType)
      reply.header(
        'content-disposition',
        `inline; filename="${encodeURIComponent(attachment.filename)}"`,
      )
      return reply.send(stream)
    } catch (err) {
      log.warn(
        { requestId, id, err: errMessage(err), event: 'upload.content.failed' },
        'upload content failed',
      )
      throw mapError(err)
    }
  }
}

function reqId(req: FastifyRequest): string {
  return (req.headers['x-request-id'] as string | undefined) ?? req.id ?? 'unknown'
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function mapError(err: unknown): Error {
  if (err instanceof UploadPolicyError) {
    if (err.code === 'RATE_LIMIT') {
      return new HttpException(err.message, HttpStatus.TOO_MANY_REQUESTS)
    }
    return new BadRequestException({ code: err.code, message: err.message })
  }
  return err instanceof Error ? err : new Error(String(err))
}

async function readBody(req: FastifyRequest): Promise<Buffer> {
  // Nest+Fastify：未登记 parser 时 req.body 可能已是 Buffer；否则读 raw
  if (Buffer.isBuffer(req.body)) {
    return req.body
  }
  if (req.body instanceof Uint8Array) {
    return Buffer.from(req.body)
  }
  const chunks: Buffer[] = []
  for await (const chunk of req.raw) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

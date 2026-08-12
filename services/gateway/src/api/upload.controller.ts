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

@Controller('api/uploads')
export class UploadController {
  constructor(@Inject(UploadService) private readonly uploads: UploadService) {}

  @Post('init')
  @HttpCode(200)
  init(@Req() req: FastifyRequest, @Body() body: UploadInitRequest): UploadInitResponse {
    try {
      return this.uploads.init(req.user!.sub, body)
    } catch (err) {
      throw mapError(err)
    }
  }

  @Get(':id/parts/:n')
  partUrl(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Param('n', ParseIntPipe) n: number,
  ): UploadPartUrlResponse {
    try {
      return this.uploads.partUrl(req.user!.sub, id, n)
    } catch (err) {
      throw mapError(err)
    }
  }

  @Put(':id/content')
  @HttpCode(204)
  async putContent(@Req() req: FastifyRequest, @Param('id') id: string): Promise<void> {
    try {
      const buf = await readBody(req)
      await this.uploads.putDirect(req.user!.sub, id, buf, req.headers['content-type'])
    } catch (err) {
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
    try {
      const buf = await readBody(req)
      await this.uploads.putPart(req.user!.sub, id, n, buf)
    } catch (err) {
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
    try {
      return await this.uploads.complete(req.user!.sub, id, body ?? {})
    } catch (err) {
      throw mapError(err)
    }
  }

  @Get(':id')
  get(@Req() req: FastifyRequest, @Param('id') id: string): Attachment {
    try {
      return this.uploads.get(req.user!.sub, id)
    } catch (err) {
      throw mapError(err)
    }
  }

  @Get(':id/content')
  async content(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Res({ passthrough: false }) reply: FastifyReply,
  ): Promise<void> {
    try {
      const { stream, attachment } = await this.uploads.openStream(req.user!.sub, id)
      reply.header('content-type', attachment.contentType)
      reply.header(
        'content-disposition',
        `inline; filename="${encodeURIComponent(attachment.filename)}"`,
      )
      return reply.send(stream)
    } catch (err) {
      throw mapError(err)
    }
  }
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

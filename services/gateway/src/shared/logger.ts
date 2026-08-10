import { LoggerService } from '@nestjs/common'
import pino, { type Logger } from 'pino'

// Q72: 结构化日志骨架即就位，跟随项目全生命周期。
// 业务代码禁止裸 console（ESLint no-console 已强制），统一用本模块导出的 logger。
const base: Logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  ...(process.env.NODE_ENV === 'development'
    ? {
        transport: {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'SYS:HH:MM:ss' },
        },
      }
    : {}),
})

/** 请求级 logger：绑定 requestId，该请求所有日志自动带 requestId（全链路追踪） */
export function requestLogger(requestId: string): Logger {
  return base.child({ requestId })
}

export const rootLogger: Logger = base

/** NestJS Logger 适配：让 NestJS 内部日志也走 pino，统一日志格式 */
export class PinoLoggerService implements LoggerService {
  constructor(private readonly logger: Logger = base) {}
  log(message: string, context?: string): void {
    this.logger.info({ context }, message)
  }
  error(message: string, trace?: string, context?: string): void {
    this.logger.error({ context, trace }, message)
  }
  warn(message: string, context?: string): void {
    this.logger.warn({ context }, message)
  }
  debug(message: string, context?: string): void {
    this.logger.debug({ context }, message)
  }
  verbose(message: string, context?: string): void {
    this.logger.trace({ context }, message)
  }
}

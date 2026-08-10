import { LoggerService } from '@nestjs/common'
import pino, { type Logger } from 'pino'

// Q72: 结构化日志骨架即就位（agent-service）。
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

export function requestLogger(requestId: string): Logger {
  return base.child({ requestId })
}

export const rootLogger: Logger = base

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

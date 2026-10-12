// 统一日志系统：agent-service 复用 @waw/logger。
export {
  rootLogger,
  requestLogger,
  PinoLoggerService,
  createLogger,
  layerLogger,
  isLayerEnabled,
  detailFor,
  LOG_LAYERS,
  LOG_DETAIL,
  LOG_ENABLED,
  LOG_LEVEL,
  LOG_SERVICE,
} from '@desktop/logger'
export type { LogLayer, LogDetail, LogFields, BaseFields } from '@desktop/logger'

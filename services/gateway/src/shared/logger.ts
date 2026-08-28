// 统一日志系统：gateway 复用 @waw/logger（pino 实例、requestLogger、PinoLoggerService、layer/detail 开关）。
// LOG_SERVICE 由各服务 env 指定（gateway）；业务代码禁止裸 console（ESLint no-console 已强制）。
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
} from '@waw/logger'
export type { LogLayer, LogDetail, LogFields, BaseFields } from '@waw/logger'

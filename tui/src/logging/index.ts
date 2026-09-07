// TUI 统一日志出口：全包唯一允许 import @waw/logger 的入口（setup 已先行应用默认值）。
// 禁止业务文件直接 import '@waw/logger'，统一从本模块取（Q72：layer/detail/requestId 契约与后端对齐）。
export { layerLogger, createLogger, rootLogger, isLayerEnabled, detailFor } from '@waw/logger'
export type { LogLayer, LogDetail } from '@waw/logger'

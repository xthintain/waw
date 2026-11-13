// 插件 Hub 的模块日志（服务与拆出的协作模块共用）。
import { rootLogger } from '@desktop/shared/logger'

export const log = rootLogger.child({ module: 'plugin-hub' })

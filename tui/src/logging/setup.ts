// 日志环境默认值（副作用 import）：必须在 @waw/logger 加载前执行——其模块体在 import 时读取 env。
// cli.ts 首个 import 本文件，保证其余依赖图加载 @waw/logger 前默认值已生效。
// TUI stdout 由 Ink 占用，pino 写 stdout 会破坏渲染 → LOG_FILE 默认 .waw/logs/tui.log（Q72）。
import { loadConfig } from '../config/env.js'

const config = loadConfig()

if (process.env.LOG_FILE === undefined) {
  process.env.LOG_FILE = config.logFile
}
if (process.env.LOG_SERVICE === undefined) {
  process.env.LOG_SERVICE = 'tui'
}

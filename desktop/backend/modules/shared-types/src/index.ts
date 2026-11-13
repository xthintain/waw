// 前后端共享契约（唯一权威）。
//
// 按领域拆在 ./ 下，本文件只做 `export *` 汇总：对外 import 路径仍是
// `@waw/shared-types`，改协议时先在这里找到对应领域文件。
// monorepo 内直接以 TS 源码作为入口（pnpm workspace 跨包读源码，省构建）。
export * from './session'
export * from './hitl'
export * from './attachments'
export * from './agent-events'
export * from './workspace'
export * from './plugins'
export * from './tools'
export * from './llm'
export * from './settings'
export * from './workflow'

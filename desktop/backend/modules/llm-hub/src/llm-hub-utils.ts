// llm-hub 共享小件：模块日志与 promise 解包。
import { rootLogger } from '@desktop/shared/logger'

export const log = rootLogger.child({ module: 'llm-hub' })

export async function resolve<T>(v: T | Promise<T>): Promise<T> {
  return await v
}

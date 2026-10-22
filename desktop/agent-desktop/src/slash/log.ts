/* eslint-disable no-console -- intentional logger facade for slash diagnostics */
export function createLogger(scope: string) {
  return {
    info: (...args: unknown[]) => console.info(`[${scope}]`, ...args),
    warn: (...args: unknown[]) => console.warn(`[${scope}]`, ...args),
    error: (...args: unknown[]) => console.error(`[${scope}]`, ...args),
    debug: (...args: unknown[]) => console.debug(`[${scope}]`, ...args),
  }
}

// 测试环境垫片：当前 jsdom 配置下不自动提供 localStorage（window.localStorage 亦缺），
// 这里装一个内存版 Storage，让依赖 localStorage 的业务代码（auth.store）可测。
import { afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'

// globals:false 下 testing-library 不会自动注册 cleanup，导致多测试用例共用同一 document 而误判重复元素。
afterEach(() => {
  cleanup()
})

if (!globalThis.localStorage) {
  const store = new Map<string, string>()
  const ls: Storage = {
    get length(): number {
      return store.size
    },
    clear(): void {
      store.clear()
    },
    getItem(k: string): string | null {
      return store.has(k) ? store.get(k)! : null
    },
    key(i: number): string | null {
      return Array.from(store.keys())[i] ?? null
    },
    removeItem(k: string): void {
      store.delete(k)
    },
    setItem(k: string, v: string): void {
      store.set(k, String(v))
    },
  }
  Object.defineProperty(globalThis, 'localStorage', {
    value: ls,
    configurable: true,
    writable: true,
  })
}

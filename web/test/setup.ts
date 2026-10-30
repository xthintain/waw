// 测试环境垫片：当前 jsdom 配置下不自动提供 localStorage（window.localStorage 亦缺），
// 这里装一个内存版 Storage，让依赖 localStorage 的业务代码（auth.store）可测。
import { afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'

// globals:false 下 testing-library 不会自动注册 cleanup，导致多测试用例共用同一 document 而误判重复元素。
afterEach(() => {
  cleanup()
  // 超时中断的用例会留下半提交的树：React 先卸掉自己知道的 root，被 abort 的那次
  // render 随后才提交进已摘除的容器。清空 body，保证下一个用例的全局查询（screen.*）
  // 不会匹配到两份同名元素。
  document.body.innerHTML = ''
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

// jsdom 未实现 CSS.escape（ChatCanvas 锚点还原用到），补 polyfill 避免测试崩溃。
if (typeof globalThis.CSS === 'undefined') {
  ;(globalThis as Record<string, unknown>).CSS = {}
}
if (typeof (globalThis.CSS as { escape?: unknown }).escape !== 'function') {
  ;(globalThis.CSS as { escape: (s: string) => string }).escape = (s: string): string => {
    return s.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`)
  }
}

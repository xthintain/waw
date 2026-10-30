import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const gatewayPort = process.env.WAW_GATEWAY_PORT ?? '3000'
const agentPort = process.env.WAW_AGENT_PORT ?? '3001'

// Vite dev server 代理：前端用相对路径，部署时由网关/入口统一（Q8 不硬编码后端 URL）
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // host: '127.0.0.1' 显式绑 IPv4：默认 localhost 在本机会解析到 ::1（仅 IPv6），
    // 导致用 IPv4 127.0.0.1 的浏览器连接被拒、页面无响应。
    host: '127.0.0.1',
    port: Number(process.env.WAW_WEB_PORT ?? process.env.PORT ?? 5173),
    strictPort: true,
    proxy: {
      // 用 127.0.0.1 而非 localhost：后端只绑 IPv4（0.0.0.0），localhost 会先解析 ::1 致代理失败
      // start:local 会注入 WAW_GATEWAY_PORT / WAW_AGENT_PORT
      '/api': `http://127.0.0.1:${gatewayPort}`,
      '/agent': { target: `ws://127.0.0.1:${agentPort}`, ws: true },
    },
  },
  test: {
    environment: 'jsdom',
    environmentOptions: { jsdom: { url: 'http://localhost:5173' } },
    globals: false,
    // `pnpm test` runs four vitest instances at once, and a jsdom mount that takes
    // 0.7s alone can cross the 5s default under that load. A timed-out test leaves
    // its tree behind (see test/setup.ts), so the failure surfaces as an unrelated
    // "found multiple elements" in the *next* test.
    testTimeout: 15_000,
    setupFiles: ['test/setup.ts'],
    include: ['test/**/*.test.{ts,tsx}', 'src/**/*.test.{ts,tsx}'],
  },
})

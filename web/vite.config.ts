import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Vite dev server 代理：前端用相对路径，部署时由网关统一入口（Q8 不硬编码后端 URL）
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // host: '127.0.0.1' 显式绑 IPv4：默认 localhost 在本机会解析到 ::1（仅 IPv6），
    // 导致用 IPv4 127.0.0.1 的浏览器连接被拒、页面无响应。
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      // 用 127.0.0.1 而非 localhost：后端只绑 IPv4（0.0.0.0），localhost 会先解析 ::1 致代理失败
      '/api': 'http://127.0.0.1:3000',
      '/agent': { target: 'ws://127.0.0.1:3001', ws: true },
    },
  },
  test: {
    environment: 'jsdom',
    environmentOptions: { jsdom: { url: 'http://localhost:5173' } },
    globals: false,
    setupFiles: ['test/setup.ts'],
    include: ['test/**/*.test.{ts,tsx}', 'src/**/*.test.{ts,tsx}'],
  },
})

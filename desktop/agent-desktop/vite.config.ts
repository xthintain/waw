import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const host = process.env.TAURI_DEV_HOST
const here = path.dirname(fileURLToPath(import.meta.url))
const proxyTarget = process.env.VITE_PROXY_TARGET || 'http://127.0.0.1:8787'
const wsTarget = process.env.VITE_WS_PROXY_TARGET || proxyTarget.replace(/^http/, 'ws')
const tuiHostTarget = process.env.VITE_TUI_HOST_PROXY || 'http://127.0.0.1:5191'

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_'],
  resolve: {
    // agent-desktop is outside the root workspace; without dedupe, react-dom can
    // hoist to repo-root react while local modules use a second copy → invalid hooks.
    dedupe: ['react', 'react-dom'],
    alias: {
      '@waw/shared-types': path.resolve(here, '../../packages/shared-types/src/index.ts'),
      react: path.resolve(here, 'node_modules/react'),
      'react-dom': path.resolve(here, 'node_modules/react-dom'),
    },
  },
  server: {
    host: host || '127.0.0.1',
    port: 5190,
    strictPort: true,
    hmr: host ? { protocol: 'ws', host, port: 5190 } : undefined,
    proxy: {
      '/api': {
        target: proxyTarget,
        changeOrigin: true,
      },
      '/agent': {
        target: wsTarget,
        ws: true,
        changeOrigin: true,
      },
      '/tui-host': {
        target: tuiHostTarget,
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/tui-host/, '') || '/',
      },
    },
  },
  preview: { host: '127.0.0.1', port: 5190, strictPort: true },
})

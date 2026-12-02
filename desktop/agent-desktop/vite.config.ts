import http from 'node:http'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const host = process.env.TAURI_DEV_HOST
const here = path.dirname(fileURLToPath(import.meta.url))
// Match the host's own override: `WAW_TUI_HOST_PORT=5300 pnpm dev` must proxy
// to 5300, not to a hardcoded 5191.
const tuiHostTarget =
  process.env.VITE_TUI_HOST_PROXY || `http://127.0.0.1:${process.env.WAW_TUI_HOST_PORT || 5191}`
// The About panel must not carry a version that drifts from package.json.
const pkg = JSON.parse(readFileSync(path.resolve(here, 'package.json'), 'utf8')) as {
  version?: string
}

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_'],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version ?? '0.0.0'),
  },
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
    watch: {
      // Cargo locks DLLs under src-tauri/target while `tauri dev` compiles;
      // watching them makes Vite die with EBUSY on Windows.
      ignored: ['**/.git/**', '**/node_modules/**', '**/src-tauri/target/**'],
    },
    proxy: {
      '/tui-host': {
        target: tuiHostTarget,
        changeOrigin: true,
        // A restarted host keeps old accepted sockets. Reusing them sends /run
        // to a process that is no longer the listener, while SSE stays there too.
        agent: new http.Agent({ keepAlive: false }),
        rewrite: (p) => p.replace(/^\/tui-host/, '') || '/',
      },
    },
  },
  preview: { host: '127.0.0.1', port: 5190, strictPort: true },
})

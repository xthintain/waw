import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    include: ['test/**/*.test.ts'],
    env: {
      // @waw/logger 在模块体读 env：测试静默所有 layerLogger 日志（避免 pino stdout 污染）
      LOG_ENABLED: 'false',
    },
  },
})

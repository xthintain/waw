import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

/** monorepo 根：packages/dev-runtime/src → ../../.. */
export function repoRoot(): string {
  return resolve(here, '../../..')
}

export function wawDir(): string {
  return join(repoRoot(), '.waw')
}

export function pgDataDir(): string {
  return join(wawDir(), 'pg')
}

export function runtimeStatePath(): string {
  return join(wawDir(), 'runtime.json')
}

export function pidFilePath(): string {
  return join(wawDir(), 'orchestrator.pid')
}

export function rootEnvPath(): string {
  return join(repoRoot(), '.env')
}

export function rootEnvExamplePath(): string {
  return join(repoRoot(), '.env.example')
}

export function serviceDir(name: 'gateway' | 'auth-service' | 'agent-service'): string {
  return join(repoRoot(), 'services', name)
}

export function webDir(): string {
  return join(repoRoot(), 'web')
}

export function ensureWawDir(): void {
  if (!existsSync(wawDir())) mkdirSync(wawDir(), { recursive: true })
}

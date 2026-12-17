import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { ensureWawDir, runtimeStatePath } from './paths.js'

export interface RuntimeState {
  entryPort: number
  gatewayPort: number
  authPort: number
  agentPort: number
  webPort: number
  postgresPort: number | null
  databaseUrl: string
  embeddedPostgres: boolean
  startedAt: string
  pids: {
    gateway?: number
    auth?: number
    agent?: number
    web?: number
  }
}

export function writeRuntimeState(state: RuntimeState, path: string = runtimeStatePath()): void {
  if (path === runtimeStatePath()) {
    ensureWawDir()
  } else {
    mkdirSync(dirname(path), { recursive: true })
  }
  writeFileSync(path, JSON.stringify(state, null, 2) + '\n', 'utf8')
}

export function readRuntimeState(): RuntimeState | null {
  const path = runtimeStatePath()
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as RuntimeState
  } catch {
    return null
  }
}

export function clearRuntimeState(path: string = runtimeStatePath()): void {
  if (existsSync(path)) {
    try {
      unlinkSync(path)
    } catch {
      /* ignore */
    }
  }
}

export function ensureDataDir(path: string): void {
  if (!existsSync(path)) mkdirSync(path, { recursive: true })
}

import { spawn, type ChildProcess } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { repoRoot, serviceDir, wawDir, webDir } from './paths.js'

export interface SpawnedService {
  name: string
  child: ChildProcess
  pid?: number
}

function pnpmBin(): string {
  return process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
}

function logDir(): string {
  const dir = join(wawDir(), 'logs')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function spawnLogged(
  name: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): SpawnedService {
  const out = createWriteStream(join(logDir(), `${name}.log`), { flags: 'a' })
  const child = spawn(pnpmBin(), args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
    // 独立进程组：stop 时用负 pid 杀掉整个 nest/vite 树
    detached: process.platform !== 'win32',
  })
  child.stdout?.pipe(out)
  child.stderr?.pipe(out)
  // 管道已接到文件；控制台再镜像一份便于前台看日志
  child.stdout?.on('data', (buf: Buffer) => {
    process.stdout.write(`[${name}] ${buf.toString()}`)
  })
  child.stderr?.on('data', (buf: Buffer) => {
    process.stderr.write(`[${name}] ${buf.toString()}`)
  })
  return { name, child, pid: child.pid }
}

export function spawnBackendServices(input: {
  databaseUrl: string
  gatewayPort: number
  authPort: number
  agentPort: number
  jwtSecret: string
}): SpawnedService[] {
  const common: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: input.databaseUrl,
    JWT_SECRET: input.jwtSecret,
    REDIS_ENABLED: '0',
    NODE_ENV: process.env.NODE_ENV ?? 'development',
  }

  const auth = spawnLogged(
    'auth',
    ['exec', 'nest', 'start', '--watch'],
    serviceDir('auth-service'),
    { ...common, PORT: String(input.authPort) },
  )

  const agent = spawnLogged(
    'agent',
    ['exec', 'nest', 'start', '--watch'],
    serviceDir('agent-service'),
    {
      ...common,
      PORT: String(input.agentPort),
      LLM_HUB_STORE_PATH: '',
      BDY_CORE_BIN: join(repoRoot(), 'native', 'bdy-core', 'dist', 'bdy-core'),
      BDY_CONFIG_HOME: join(repoRoot(), '.waw', 'bdy'),
    },
  )

  const gateway = spawnLogged(
    'gateway',
    ['exec', 'nest', 'start', '--watch'],
    serviceDir('gateway'),
    {
      ...common,
      PORT: String(input.gatewayPort),
      AUTH_SERVICE_URL: `http://127.0.0.1:${input.authPort}`,
      AGENT_SERVICE_URL: `http://127.0.0.1:${input.agentPort}`,
    },
  )

  return [auth, agent, gateway]
}

export function spawnWeb(webPort: number, gatewayPort: number, agentPort: number): SpawnedService {
  // Vite 仅作内部源；浏览器走 entry 反代。仍配置 proxy 以便直接访问 webPort 调试。
  return spawnLogged(
    'web',
    ['exec', 'vite', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'],
    webDir(),
    {
      ...process.env,
      // 同源入口：前端相对路径 /api /agent
      VITE_API_URL: '/api',
      VITE_WS_URL: '/agent',
      // 8787 是持续集成/人工验收环境：error 必须进入 gateway 查询链路。
      VITE_LOG_REPORT_IN_DEV: '1',
      // vite.config 里写死了 3000/3001；通过环境无法覆盖 proxy，
      // 但入口反代不依赖 Vite proxy。直接访问 webPort 时仍指向内部 gateway/agent。
      WAW_GATEWAY_PORT: String(gatewayPort),
      WAW_AGENT_PORT: String(agentPort),
    },
  )
}

export async function stopChildren(services: SpawnedService[]): Promise<void> {
  await Promise.all(
    services.map(
      (s) =>
        new Promise<void>((resolve) => {
          const pid = s.child.pid
          if (!pid || s.child.killed || s.child.exitCode !== null) {
            resolve()
            return
          }
          const done = () => resolve()
          s.child.once('exit', done)
          try {
            if (process.platform === 'win32') {
              spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
            } else {
              try {
                process.kill(-pid, 'SIGTERM')
              } catch {
                s.child.kill('SIGTERM')
              }
            }
          } catch {
            resolve()
            return
          }
          setTimeout(() => {
            try {
              if (process.platform === 'win32') {
                spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
              } else {
                try {
                  process.kill(-pid, 'SIGKILL')
                } catch {
                  s.child.kill('SIGKILL')
                }
              }
            } catch {
              /* ignore */
            }
            resolve()
          }, 5000)
        }),
    ),
  )
}

export function buildSharedTypes(): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(pnpmBin(), ['--filter', '@waw/shared-types', 'build'], {
      cwd: repoRoot(),
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('shared-types build'))))
  })
}

export function buildLlmCompat(): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(pnpmBin(), ['--filter', '@waw/llm-compat', 'build'], {
      cwd: repoRoot(),
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('llm-compat build'))))
  })
}

export function buildPlanCore(): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(pnpmBin(), ['--filter', '@waw/plan-core', 'build'], {
      cwd: repoRoot(),
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('plan-core build'))))
  })
}

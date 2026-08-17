import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { repoRoot, serviceDir } from './paths.js'

function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${cmd} ${args.join(' ')} exited ${code}`))
    })
  })
}

/** auth + agent prisma db push（跨平台，不依赖 migrate 历史） */
export async function pushPrismaSchemas(databaseUrl: string): Promise<void> {
  const env = { ...process.env, DATABASE_URL: databaseUrl }
  const root = repoRoot()
  const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'

  await run(
    pnpm,
    ['exec', 'prisma', 'db', 'push', '--skip-generate'],
    join(serviceDir('auth-service')),
    env,
  )
  // agent-service 的 prisma 可能在服务目录
  await run(
    pnpm,
    ['exec', 'prisma', 'db', 'push', '--skip-generate'],
    join(serviceDir('agent-service')),
    env,
  )
  // 确保 client 已生成（首次 clone）
  await run(pnpm, ['--filter', '@waw/auth-service', 'prisma:generate'], root, env)
  await run(pnpm, ['--filter', '@waw/agent-service', 'prisma:generate'], root, env)
}

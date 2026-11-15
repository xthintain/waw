#!/usr/bin/env node
/**
 * 上下文自动压缩冒烟：调低 DeepSeek compressThreshold → 灌入长历史 → WS run → 校验 context_stats.compressed
 *
 * 模型压缩是异步的：达阈值的那一轮只看到 `compressing=true`，摘要要到下一次 run
 * 开头才套用。没压缩过的会话需要两轮，脚本按需自动补第二轮。
 * 用法: node scripts/context-compress-smoke.mjs
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const requirePkg = createRequire(resolve(ROOT, 'services/auth-service/package.json'))
const jwt = requirePkg('jsonwebtoken')
const { PrismaClient } = createRequire(import.meta.url)(
  resolve(ROOT, 'services/agent-service/generated/prisma-agent-client/index.js'),
)

const GATEWAY = process.env.GATEWAY_URL ?? 'http://127.0.0.1:3000/api'
const WS_BASE = process.env.WS_URL ?? 'ws://127.0.0.1:3001/agent'
const EMAIL = process.env.SMOKE_EMAIL ?? 'demo@example.com'
const PASSWORD = process.env.SMOKE_PASSWORD ?? 'Demo1234'
const MODEL_ID = process.env.SMOKE_MODEL_ID ?? '6b31c501-7acc-45cc-9eea-55223bf6c1eb'
/** 测试用低阈值，易触发压缩（字符估算 ~4 chars/token） */
const TEST_COMPRESS_THRESHOLD = Number(process.env.SMOKE_COMPRESS_THRESHOLD ?? 600)
const SESSION_ID = process.env.SMOKE_SESSION_ID ?? 'scompress01'
const RUN_TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS ?? 90_000)

function loadEnv(key) {
  if (process.env[key]) return process.env[key]
  for (const p of [resolve(ROOT, '.env'), resolve(ROOT, 'services/agent-service/.env')]) {
    try {
      const m = readFileSync(p, 'utf8').match(new RegExp(`^${key}=(.+)$`, 'm'))
      if (m) return m[1].trim()
    } catch {
      /* ignore */
    }
  }
  return undefined
}

async function getAccessToken() {
  try {
    const res = await fetch(`${GATEWAY}/auth/local/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    })
    if (!res.ok) throw new Error(await res.text())
    const auth = await res.json()
    return { token: auth.accessToken, userId: auth.userId }
  } catch (err) {
    const secret = loadEnv('JWT_SECRET')
    if (!secret) throw err
    console.log(`   login skipped (${String(err).slice(0, 50)}…), mint JWT`)
    const token = jwt.sign(
      { sub: 'smoke-user', email: EMAIL, type: 'access' },
      secret,
      { expiresIn: '15m' },
    )
    return { token, userId: 'smoke-user' }
  }
}

function buildFatHistory(count = 16) {
  return Array.from({ length: count }, (_, i) => ({
    role: 'user',
    content: `[压缩测试历史 #${i}] ${'上下文填充'.repeat(80)}`,
  }))
}

async function updateModelThreshold(token) {
  const res = await fetch(`${GATEWAY}/llm-hub/models/${encodeURIComponent(MODEL_ID)}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      compressThresholdTokens: TEST_COMPRESS_THRESHOLD,
      contextTokens: 128000,
    }),
  })
  if (!res.ok) throw new Error(`update model failed: ${res.status} ${await res.text()}`)
  return res.json()
}

async function seedSessionMemory(userId) {
  const prisma = new PrismaClient({
    datasources: { db: { url: loadEnv('DATABASE_URL') } },
  })
  const history = buildFatHistory()
  try {
    await prisma.wawSession.upsert({
      where: { id: SESSION_ID },
      create: {
        id: SESSION_ID,
        userId,
        title: '压缩测试会话',
        activeModelId: MODEL_ID,
      },
      update: {
        userId,
        title: '压缩测试会话',
        activeModelId: MODEL_ID,
        updatedAt: new Date(),
      },
    })
    await prisma.wawSessionMemory.upsert({
      where: { sessionId: SESSION_ID },
      create: {
        sessionId: SESSION_ID,
        userId,
        llmMessages: history,
        uiMessages: [],
      },
      update: {
        userId,
        llmMessages: history,
        updatedAt: new Date(),
      },
    })
    const chars = history.reduce((n, m) => n + m.content.length, 0)
    const estTokens = Math.ceil(chars / 4)
    console.log(`   seeded ${history.length} msgs, ~${estTokens} est tokens`)
    return estTokens
  } finally {
    await prisma.$disconnect()
  }
}

function runWithCompressionCheck(token, modelId) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}?token=${encodeURIComponent(token)}`)
    let contextStats = null
    let sawCompressing = false
    let done = false
    const timer = setTimeout(() => {
      ws.close()
      reject(new Error(`timeout; contextStats=${JSON.stringify(contextStats)}`))
    }, RUN_TIMEOUT_MS)

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          event: 'agent',
          data: {
            type: 'run',
            agentId: 'default',
            input: '压缩测试：用一句话确认收到即可',
            sessionId: SESSION_ID,
            modelId,
          },
        }),
      )
    }

    ws.onmessage = (ev) => {
      let event
      try {
        event = JSON.parse(ev.data)
      } catch {
        return
      }
      if (event.type === 'context_stats') {
        contextStats = event
        if (event.compressing) sawCompressing = true
        console.log('   context_stats:', JSON.stringify(event))
      }
      if (event.type === 'done') {
        done = true
        clearTimeout(timer)
        ws.close()
        resolve({ contextStats, sawCompressing, done })
      }
      if (event.type === 'error') {
        clearTimeout(timer)
        ws.close()
        reject(new Error(event.message ?? 'run error'))
      }
    }

    ws.onerror = () => {
      clearTimeout(timer)
      reject(new Error('websocket error'))
    }
  })
}

async function main() {
  console.log('1. auth…')
  const { token, userId } = await getAccessToken()
  console.log(`   userId=${userId}`)

  console.log(`2. 调整 DeepSeek 压缩阈值 → ${TEST_COMPRESS_THRESHOLD} tokens…`)
  const model = await updateModelThreshold(token)
  console.log(
    `   model=${model.modelId} threshold=${model.compressThresholdTokens} ctx=${model.contextTokens}`,
  )

  console.log('3. 灌入长历史到会话 memory…')
  const est = await seedSessionMemory(userId)
  if (est <= TEST_COMPRESS_THRESHOLD) {
    throw new Error(`seed too small: ${est} <= threshold ${TEST_COMPRESS_THRESHOLD}`)
  }

  console.log('4. 第一轮 WS run（达阈值时启动后台摘要）…')
  const first = await runWithCompressionCheck(token, MODEL_ID)
  if (!first.contextStats) throw new Error('no context_stats event received')
  let contextStats = first.contextStats
  if (!contextStats.compressed) {
    if (!first.sawCompressing) {
      throw new Error(
        `compression NOT triggered (used=${contextStats.usedTokens} threshold=${contextStats.thresholdTokens})`,
      )
    }
    // 摘要由后台任务生成，下一次 run 开始时才套用到 history（异步压缩的设计）。
    console.log('   已看到 compressing=true，摘要将在下一轮应用')
    console.log('5. 第二轮 WS run（校验摘要生效）…')
    const second = await runWithCompressionCheck(token, MODEL_ID)
    if (!second.contextStats) throw new Error('no context_stats event in second run')
    contextStats = second.contextStats
    if (!contextStats.compressed) {
      throw new Error(
        `summary NOT applied on next run (used=${contextStats.usedTokens} threshold=${contextStats.thresholdTokens})`,
      )
    }
  }

  console.log('PASS: 自动压缩已触发')
  console.log(
    `   used=${contextStats.usedTokens} limit=${contextStats.limitTokens} threshold=${contextStats.thresholdTokens} compressed=true`,
  )
}

main().catch((err) => {
  console.error('FAIL:', err.message ?? err)
  process.exit(1)
})

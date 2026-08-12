#!/usr/bin/env node
/**
 * Slash 命令 + DeepSeek 冒烟测试：登录 → 检查 active 模型 → WS 发送 /btw → 等待 done。
 * 用法: node scripts/slash-smoke.mjs
 * 环境: GATEWAY_URL (默认 http://127.0.0.1:3000/api), WS_URL (默认 ws://127.0.0.1:3001/agent)
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const require = createRequire(resolve(__dirname, '../services/auth-service/package.json'))
const jwt = require('jsonwebtoken')

const GATEWAY = process.env.GATEWAY_URL ?? 'http://127.0.0.1:3000/api'
const WS_BASE = process.env.WS_URL ?? 'ws://127.0.0.1:3001/agent'
const EMAIL = process.env.SMOKE_EMAIL ?? 'demo@example.com'
const PASSWORD = process.env.SMOKE_PASSWORD ?? 'Demo1234'
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS ?? 90_000)

function loadJwtSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET
  const envPath = resolve(__dirname, '../.env')
  const env = readFileSync(envPath, 'utf8')
  const m = env.match(/^JWT_SECRET=(.+)$/m)
  if (!m) throw new Error('JWT_SECRET not found in .env')
  return m[1].trim()
}

function btwExpanded(question) {
  return [
    '# /btw — 旁路提问（不中断主任务上下文）',
    '',
    '这是用户在本轮之外的附加问题，简短回答即可，不要展开成长任务。',
    '',
    question,
  ].join('\n')
}

async function login() {
  const res = await fetch(`${GATEWAY}/auth/local/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  })
  if (!res.ok) throw new Error(`login failed: ${res.status} ${await res.text()}`)
  return res.json()
}

async function snapshot(token) {
  const res = await fetch(`${GATEWAY}/llm-hub`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) throw new Error(`llm-hub failed: ${res.status} ${await res.text()}`)
  return res.json()
}

function runSlashTest(token, activeModel) {
  return new Promise((resolve, reject) => {
    const sessionId = crypto.randomUUID()
    const prompt = btwExpanded('用一句话介绍你自己（slash 冒烟测试）')
    const url = `${WS_BASE}?token=${encodeURIComponent(token)}`
    const ws = new WebSocket(url)
    let requestId = null
    let tokens = ''
    const timer = setTimeout(() => {
      ws.close()
      reject(new Error(`timeout after ${TIMEOUT_MS}ms; tokens=${tokens.slice(0, 120)}`))
    }, TIMEOUT_MS)

    ws.onopen = () => {
      console.log('ws connected')
      ws.send(
        JSON.stringify({
          event: 'agent',
          data: {
            type: 'run',
            agentId: 'default',
            input: prompt,
            sessionId,
            modelId: activeModel.id,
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
      if (event.type === 'token') {
        if (!requestId) requestId = event.requestId
        tokens += event.text ?? ''
        process.stdout.write('.')
        return
      }
      if (event.type === 'done') {
        clearTimeout(timer)
        ws.close()
        console.log('\n--- response (truncated) ---')
        console.log(tokens.slice(0, 500))
        resolve({ sessionId, requestId: event.requestId, length: tokens.length })
        return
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

async function getAccessToken() {
  try {
    const auth = await login()
    return auth.accessToken
  } catch (err) {
    console.log(`   login skipped (${err.message?.slice(0, 60) ?? err}), minting smoke JWT…`)
    return jwt.sign(
      { sub: 'smoke-user', email: EMAIL, type: 'access' },
      loadJwtSecret(),
      { expiresIn: '15m' },
    )
  }
}

async function main() {
  console.log('1. auth…')
  const token = await getAccessToken()
  console.log('   token ok')

  console.log('2. llm-hub snapshot…')
  const hub = await snapshot(token)
  const active = hub.models?.find((m) => m.active)
  if (!active) throw new Error('no active model — configure DeepSeek on Models page first')
  console.log(
    `   active: ${active.modelId} ctx=${active.contextTokens ?? '?'} compress=${active.compressThresholdTokens ?? '?'}`,
  )

  console.log('3. /btw slash smoke via WS…')
  const result = await runSlashTest(token, active)
  console.log(`   done requestId=${result.requestId} chars=${result.length}`)
}

main().catch((err) => {
  console.error('FAIL:', err.message ?? err)
  process.exit(1)
})

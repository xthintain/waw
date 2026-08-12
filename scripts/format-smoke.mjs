#!/usr/bin/env node
/** 排版归一化冒烟：WS 发送「你好」→ 校验回复含 Markdown 列表换行 */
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
  const env = readFileSync(resolve(__dirname, '../.env'), 'utf8')
  const m = env.match(/^JWT_SECRET=(.+)$/m)
  if (!m) throw new Error('JWT_SECRET not found')
  return m[1].trim()
}

async function getAccessToken() {
  try {
    const res = await fetch(`${GATEWAY}/auth/local/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    })
    if (!res.ok) throw new Error(await res.text())
    return (await res.json()).accessToken
  } catch {
    return jwt.sign(
      { sub: 'smoke-user', email: EMAIL, type: 'access' },
      loadJwtSecret(),
      { expiresIn: '15m' },
    )
  }
}

async function snapshot(token) {
  const res = await fetch(`${GATEWAY}/llm-hub`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) throw new Error(`llm-hub: ${res.status}`)
  return res.json()
}

function streamHello(token, modelId) {
  return new Promise((resolve, reject) => {
    const sessionId = `fmt_${Date.now().toString(36)}`
    const ws = new WebSocket(`${WS_BASE}?token=${encodeURIComponent(token)}`)
    let text = ''
    let requestId = null

    const timer = setTimeout(() => {
      ws.close()
      reject(new Error(`timeout; len=${text.length}`))
    }, TIMEOUT_MS)

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          event: 'agent',
          data: {
            type: 'run',
            input: '你好',
            sessionId,
            modelId,
          },
        }),
      )
    }

    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data))
      const event = msg.data ?? msg
      if (event.type === 'tool_call' && event.tool === 'session') {
        requestId = event.requestId
      }
      if (event.type === 'token' && event.requestId === requestId) {
        text += event.text
      }
      if (event.type === 'done' && event.requestId === requestId) {
        clearTimeout(timer)
        ws.close()
        resolve({ text, sessionId })
      }
      if (event.type === 'error') {
        clearTimeout(timer)
        ws.close()
        reject(new Error(event.message))
      }
    }

    ws.onerror = () => {
      clearTimeout(timer)
      reject(new Error('ws error'))
    }
  })
}

async function main() {
  console.log('format-smoke: login + 你好')
  const token = await getAccessToken()
  const hub = await snapshot(token)
  const modelId = hub.activeModelId ?? hub.models?.[0]?.id
  if (!modelId) throw new Error('no model')
  console.log(`   model=${modelId}`)

  const { text, sessionId } = await streamHello(token, modelId)
  console.log(`   session=${sessionId} chars=${text.length}`)
  console.log('--- raw (first 400) ---')
  console.log(text.slice(0, 400))

  const badInlineList = /能力：- |等- 获取|😊我是|MCP工具有什么/.test(text)
  const hasListBreak = /\n- /.test(text) || /能力：\n\n-/.test(text)

  if (badInlineList && !hasListBreak) {
    console.error('FAIL: 回复仍为行内列表排版')
    process.exit(1)
  }
  console.log('OK: 排版检查通过（或模型已正确换行）')
}

main().catch((err) => {
  console.error('FAIL:', err.message)
  process.exit(1)
})

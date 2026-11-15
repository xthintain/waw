#!/usr/bin/env node
/**
 * 流式对话冒烟：WS run → 校验 run_started / token / done / run_timing
 *
 * agent-service 默认不直播正文（`streamContent` opt-in 关闭）：一轮的最终正文
 * 会挂起到回合结束再作为一条 token 帧下发，工具轮前的规划句则收进 thinking。
 * 因此「分片数 > 1」不是本链路的契约，这里只要求至少一帧正文并完整收尾；
 * 分片数、TTFT 与跨度仍作为指标打印，用于观察上游是否真的逐块产出。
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
const PROMPT =
  process.env.SMOKE_PROMPT ??
  '用三句话介绍流式输出：每句话单独成行，不要多余内容。'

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
  } catch (err) {
    console.log(`   login skipped (${String(err).slice(0, 50)}…), mint JWT`)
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

function streamChat(token, modelId) {
  return new Promise((resolve, reject) => {
    const sessionId = `sstream_${Date.now().toString(36)}`
    const ws = new WebSocket(`${WS_BASE}?token=${encodeURIComponent(token)}`)
    const chunks = []
    const events = []
    let requestId = null
    let runStartedAt = null
    let firstTokenAt = null
    let lastTokenAt = null

    const timer = setTimeout(() => {
      ws.close()
      reject(new Error(`timeout; chunks=${chunks.length} events=${events.join(',')}`))
    }, TIMEOUT_MS)

    ws.onopen = () => {
      console.log('   ws connected')
      ws.send(
        JSON.stringify({
          event: 'agent',
          data: {
            type: 'run',
            agentId: 'default',
            input: PROMPT,
            sessionId,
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

      if (!events.includes(event.type)) events.push(event.type)

      if (event.type === 'run_started') {
        runStartedAt = Date.now()
        requestId = event.requestId
        console.log(`   ← run_started requestId=${event.requestId}`)
        return
      }

      if (event.type === 'context_stats') {
        console.log(
          `   ← context_stats used=${event.usedTokens} compressed=${event.compressed}`,
        )
        return
      }

      if (event.type === 'token') {
        const now = Date.now()
        if (!firstTokenAt) firstTokenAt = now
        lastTokenAt = now
        if (!requestId) requestId = event.requestId
        chunks.push(event.text ?? '')
        process.stdout.write(event.text ?? '')
        return
      }

      if (event.type === 'run_timing') {
        console.log(`\n   ← run_timing elapsedMs=${event.elapsedMs}`)
        return
      }

      if (event.type === 'done') {
        clearTimeout(timer)
        ws.close()
        const text = chunks.join('')
        const ttft = firstTokenAt && runStartedAt ? firstTokenAt - runStartedAt : null
        const streamSpan = firstTokenAt && lastTokenAt ? lastTokenAt - firstTokenAt : null
        resolve({
          sessionId,
          requestId: event.requestId,
          text,
          chunkCount: chunks.length,
          ttftMs: ttft,
          streamSpanMs: streamSpan,
          eventTypes: events,
        })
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

async function main() {
  console.log('1. auth…')
  const token = await getAccessToken()
  console.log('   ok')

  console.log('2. active model…')
  const hub = await snapshot(token)
  const active = hub.models?.find((m) => m.active)
  if (!active) throw new Error('no active model')
  console.log(`   ${active.modelId} (${active.id.slice(0, 8)}…)`)

  console.log('3. 流式对话…')
  console.log(`   用户: ${PROMPT}`)
  console.log('   助手: ', { end: '' })
  const r = await streamChat(token, active.id)

  console.log('\n--- 流式指标 ---')
  console.log(`   token 分片数: ${r.chunkCount}`)
  console.log(`   首 token 延迟 (TTFT): ${r.ttftMs ?? '?'} ms`)
  console.log(`   流式跨度: ${r.streamSpanMs ?? '?'} ms`)
  console.log(`   总字符: ${r.text.length}`)
  console.log(`   事件序列: ${r.eventTypes.join(' → ')}`)

  if (r.chunkCount < 1) {
    throw new Error('没有收到任何 token 帧（正文未下发）')
  }
  if (!r.text.trim()) {
    throw new Error('回复为空')
  }
  if (!r.eventTypes.includes('run_started') || !r.eventTypes.includes('done')) {
    throw new Error('缺少 run_started 或 done')
  }

  console.log('PASS: 流式对话正常')
}

main().catch((err) => {
  console.error('FAIL:', err.message ?? err)
  process.exit(1)
})

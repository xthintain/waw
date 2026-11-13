// A fake OpenAI-chat endpoint for the stability scenarios.
//
//   normal    → `ACK#<marker> …` (the marker comes from `[[T:n]]` in the prompt)
//               plus `[[CHECK]]` support: echoes how much history the host sent
//   [[SLOW]]  → 200 chunks at 100 ms, long enough to interrupt or disconnect
//   summary   → the compaction prompt; sleeps SUMMARY_DELAY_MS first, so the
//               blocking strip and the held next run are observable
//
// Aborts are detected on the response socket, so "the host stopped reading"
// is visible in the log as `aborted` instead of a silent 8-second burn.
import http from 'node:http'
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

const STAB_DIR = process.env.STAB_DIR || '/tmp/waw-desktop-stability'
const PORT = Number(process.env.STAB_LLM_PORT || 5302)
const LOG = process.env.STAB_LLM_LOG || join(STAB_DIR, 'logs', 'llm.log')
const SUMMARY_DELAY_MS = Number(process.env.SUMMARY_DELAY_MS || 8000)
const SUMMARY_REPLY = process.env.SUMMARY_REPLY || '【压缩摘要】关键结论：A、B、C；待办：D。'
const REPLY_CHARS = Number(process.env.REPLY_CHARS || 1200)

mkdirSync(dirname(LOG), { recursive: true })
const log = (line) => appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`)

function userTexts(messages) {
  const out = []
  for (const m of messages ?? []) {
    if (m.role !== 'user') continue
    if (typeof m.content === 'string') out.push(m.content)
    else if (Array.isArray(m.content)) {
      for (const part of m.content) if (part?.type === 'text' && part.text) out.push(part.text)
    }
  }
  return out
}

const chunk = (delta, finish = null) =>
  `data: ${JSON.stringify({
    id: 'chatcmpl-fake',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: 'fake-1',
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const t = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        resolve()
      },
      { once: true },
    )
  })

const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
    res.writeHead(404).end('not found')
    return
  }
  const started = Date.now()
  let raw = ''
  for await (const buf of req) raw += buf
  let body = {}
  try {
    body = JSON.parse(raw)
  } catch {
    res.writeHead(400).end('bad json')
    return
  }
  const messages = body.messages ?? []
  const users = userTexts(messages)
  const joined = JSON.stringify(messages)
  const lastUser = users[users.length - 1] ?? ''
  const mode = joined.includes('上下文压缩器')
    ? 'summary'
    : lastUser.includes('[[SLOW]]')
      ? 'slow'
      : 'normal'
  const marker = (lastUser.match(/\[\[T:([^\]]+)\]\]/) ?? [])[1] ?? '?'
  log(
    `req mode=${mode} marker=${marker} msgs=${messages.length} users=${users.length} chars=${joined.length} tools=${(body.tools ?? []).length} model=${body.model}`,
  )

  const abort = new AbortController()
  // A client that aborts destroys the socket; `req`'s stream closed long ago
  // (its body was consumed), so watch the response side.
  res.on('close', () => {
    if (!res.writableEnded) abort.abort()
  })

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  const write = (text) => {
    if (abort.signal.aborted || res.writableEnded) return false
    res.write(text)
    return true
  }

  try {
    if (mode === 'summary') {
      await sleep(SUMMARY_DELAY_MS, abort.signal)
      write(chunk({ role: 'assistant', content: '' }))
      for (let i = 0; i < SUMMARY_REPLY.length; i += 8) {
        if (!write(chunk({ content: SUMMARY_REPLY.slice(i, i + 8) }))) break
        await sleep(15, abort.signal)
      }
    } else if (mode === 'slow') {
      write(chunk({ role: 'assistant', content: `SLOW-START#${marker} ` }))
      for (let i = 0; i < 200; i += 1) {
        if (!write(chunk({ content: `chunk${i} ` }))) break
        await sleep(100, abort.signal)
      }
    } else {
      const head = /\[\[CHECK\]\]/.test(lastUser)
        ? `CHECK users=${users.length} chars=${joined.length} first=${(users[0] ?? '').slice(0, 40)} :: `
        : `ACK#${marker} `
      const text = head + 'stability filler '.repeat(Math.ceil(REPLY_CHARS / 17))
      write(chunk({ role: 'assistant', content: '' }))
      for (let i = 0; i < text.length; i += 60) {
        if (!write(chunk({ content: text.slice(i, i + 60) }))) break
        await sleep(12, abort.signal)
      }
    }
  } finally {
    if (!abort.signal.aborted && !res.writableEnded) {
      write(chunk({}, 'stop'))
      write('data: [DONE]\n\n')
      res.end()
      log(`done mode=${mode} marker=${marker} ms=${Date.now() - started}`)
    } else {
      log(`aborted mode=${mode} marker=${marker} ms=${Date.now() - started}`)
      if (!res.writableEnded) res.end()
    }
  }
})

server.listen(PORT, '127.0.0.1', () => log(`listening ${PORT}`))

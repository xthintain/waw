#!/usr/bin/env node
/**
 * 工作流全链路冒烟：登录 → session → object_info → validate → template → run → poll
 * 用法: node scripts/workflow-smoke.mjs
 */
const GATEWAY = process.env.GATEWAY_URL ?? 'http://127.0.0.1:3000/api'
const EMAIL = process.env.SMOKE_EMAIL ?? 'demo@example.com'
const PASSWORD = process.env.SMOKE_PASSWORD ?? 'Demo1234'

async function req(path, { method = 'GET', token, body } = {}) {
  const headers = {}
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(`${GATEWAY}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let data
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  if (!res.ok) {
    const err = new Error(`${method} ${path} → ${res.status}: ${typeof data === 'string' ? data : JSON.stringify(data)}`)
    err.status = res.status
    err.data = data
    throw err
  }
  return data
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

async function main() {
  const issues = []
  console.log('[1] login')
  let auth
  try {
    auth = await req('/auth/local/login', {
      method: 'POST',
      body: { email: EMAIL, password: PASSWORD },
    })
  } catch (e) {
    if (e.status === 401 || e.status === 404) {
      console.log('  login failed, try register…')
      auth = await req('/auth/local/register', {
        method: 'POST',
        body: { email: EMAIL, password: PASSWORD },
      })
    } else throw e
  }
  const token = auth.accessToken
  assert(token, 'no accessToken')

  console.log('[2] create session')
  const session = await req('/sessions', {
    method: 'POST',
    token,
    body: { title: 'workflow-smoke' },
  })
  assert(session?.id, 'no session id')
  console.log('  session=', session.id)

  console.log('[3] object_info')
  const info = await req('/workflows/object_info', { token })
  const classes = Object.keys(info ?? {})
  console.log('  nodes=', classes.length, classes.slice(0, 8).join(','), '…')
  assert(classes.includes('Agent'), 'missing Agent in object_info')
  assert(classes.includes('TextCombine'), 'missing TextCombine')
  assert(info.Agent?.output, 'Agent missing output types')

  console.log('[4] validate good prompt')
  const prompt = {
    '1': { class_type: 'InputText', inputs: { text: 'smoke-hello' } },
    '2': { class_type: 'Output', inputs: { value: ['1', 0], key: 'result' } },
  }
  const vOk = await req('/workflows/validate', { method: 'POST', token, body: { prompt } })
  assert(vOk.ok === true, `validate should pass: ${JSON.stringify(vOk)}`)
  console.log('  order=', vOk.order)

  console.log('[5] validate type mismatch')
  const bad = {
    '1': { class_type: 'InputInt', inputs: { value: 1 } },
    '2': { class_type: 'Agent', inputs: { prompt: ['1', 0] } },
  }
  const vBad = await req('/workflows/validate', { method: 'POST', token, body: { prompt: bad } })
  assert(vBad.ok === false, 'mismatch should fail')
  assert(
    (vBad.errors ?? []).some((e) => String(e).includes('type mismatch')),
    `expected type mismatch, got ${JSON.stringify(vBad)}`,
  )

  console.log('[6] save template')
  const tpl = await req('/workflows/templates', {
    method: 'POST',
    token,
    body: { name: `smoke-${Date.now()}`, description: 'auto smoke', prompt },
  })
  assert(tpl?.id, 'template id missing')
  const list = await req('/workflows/templates', { token })
  assert(Array.isArray(list) && list.some((t) => t.id === tpl.id), 'template not listed')

  console.log('[7] create run (InputText→Output)')
  const run = await req('/workflows/runs', {
    method: 'POST',
    token,
    body: { sessionId: session.id, prompt },
  })
  assert(run?.id, 'run id missing')
  console.log('  run=', run.id, 'sandbox=', run.sandboxMode, 'status=', run.status)

  console.log('[8] poll run')
  let final = run
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 150))
    final = await req(`/workflows/runs/${encodeURIComponent(run.id)}`, { token })
    if (final.status === 'completed' || final.status === 'failed' || final.status === 'cancelled') break
  }
  console.log('  final=', final.status, 'outputs=', JSON.stringify(final.outputs))
  assert(final.status === 'completed', `run not completed: ${JSON.stringify(final)}`)
  assert(final.outputs?.result === 'smoke-hello', `unexpected outputs: ${JSON.stringify(final.outputs)}`)

  console.log('[9] Agent run (may use stub LLM)')
  const agentPrompt = {
    '1': { class_type: 'InputText', inputs: { text: '只回复：OK' } },
    '2': { class_type: 'Agent', inputs: { prompt: ['1', 0] } },
    '3': { class_type: 'Output', inputs: { value: ['2', 0] } },
  }
  const vAgent = await req('/workflows/validate', {
    method: 'POST',
    token,
    body: { prompt: agentPrompt },
  })
  assert(vAgent.ok, `agent graph invalid: ${JSON.stringify(vAgent)}`)
  const agentRun = await req('/workflows/runs', {
    method: 'POST',
    token,
    body: { sessionId: session.id, prompt: agentPrompt, resources: { timeoutSec: 60 } },
  })
  let agentFinal = agentRun
  for (let i = 0; i < 80; i++) {
    await new Promise((r) => setTimeout(r, 250))
    agentFinal = await req(`/workflows/runs/${encodeURIComponent(agentRun.id)}`, { token })
    if (
      agentFinal.status === 'completed' ||
      agentFinal.status === 'failed' ||
      agentFinal.status === 'cancelled'
    ) {
      break
    }
  }
  console.log('  agentFinal=', agentFinal.status, 'error=', agentFinal.error ?? '')
  if (agentFinal.status !== 'completed') {
    issues.push(`Agent run ended ${agentFinal.status}: ${agentFinal.error ?? 'no error'}`)
  } else {
    console.log('  agent outputs=', JSON.stringify(agentFinal.outputs))
  }

  console.log('[10] tools catalog includes workflow_*')
  const tools = await req('/tools', { token })
  const names = (tools ?? []).map((t) => t.name)
  for (const n of [
    'workflow::list_nodes',
    'workflow::get_node_info',
    'workflow::validate',
    'workflow::save_template',
    'workflow::run',
    'workflow::build_link',
  ]) {
    if (!names.includes(n)) issues.push(`missing tool ${n}`)
  }
  console.log('  workflow tools ok?', !issues.some((i) => i.startsWith('missing tool')))

  console.log('[11] cleanup template')
  await req(`/workflows/templates/${encodeURIComponent(tpl.id)}`, { method: 'DELETE', token })

  if (issues.length) {
    console.error('\nISSUES FOUND:')
    for (const i of issues) console.error(' -', i)
    process.exit(2)
  }
  console.log('\nALL SMOKE CHECKS PASSED')
}

main().catch((e) => {
  console.error('SMOKE FAILED', e)
  process.exit(1)
})

// The desktop stability scenarios. Each one is independent (its own sessions)
// and drives the real host, so several can be re-run in any order except
// `restart`, which replaces the host process.
//
//   node scripts/desktop-stability/scenarios.mjs            # all, in this order
//   node scripts/desktop-stability/scenarios.mjs soak compact
//
// Start the fake endpoint and a scratch host first — see README.md.
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import {
  BASE,
  createEvents,
  getJson,
  hostAlive,
  hostPid,
  newSession,
  post,
  rssMb,
  runTurn,
  scoped,
  sessionFile,
  sleep,
  startHost,
  textOf,
  waitHostDown,
  waitHostUp,
} from './lib.mjs'

const STAB_LOG_DIR = `${process.env.STAB_DIR || '/tmp/waw-desktop-stability'}/logs`

/** ~720 chars of meaningless context, to move the meter deliberately. */
const pad = (n) =>
  `长上下文填充 ${n}：` + '这一段用于把上下文推过压缩阈值，内容没有语义。'.repeat(120)
const CHUNK_IDX = (text) => {
  const seen = []
  for (const m of text.matchAll(/chunk(\d+)/g)) {
    const n = Number(m[1])
    if (seen[seen.length - 1] !== n) seen.push(n)
  }
  return seen
}
function readSession(id) {
  const lines = readFileSync(sessionFile(id), 'utf8').trim().split('\n')
  const out = { lines, messages: [], blocks: [], meta: null, draft: null, bad: [] }
  for (const [i, line] of lines.entries()) {
    try {
      const rec = JSON.parse(line)
      if (rec.meta) out.meta = rec.meta
      else if (rec.m) out.messages.push(rec.m)
      else if (rec.b) out.blocks.push(rec.b)
      // Text a live run has streamed but not committed (crash protection).
      else if (typeof rec.draft === 'string') out.draft = rec.draft
    } catch {
      out.bad.push(i)
    }
  }
  return out
}

// ── S1: one long session ───────────────────────────────────────────────────
async function soak({ turns = 25 } = {}) {
  const events = await createEvents(0)
  const sid = await newSession('soak')
  const pid = hostPid()
  const rows = []
  for (let turn = 1; turn <= turns; turn += 1) {
    const prompt = `[[T:${turn}]] 背景资料 ${turn}：稳定性测试期间用户提到的事项与约束。`.repeat(
      2 + (turn % 5),
    )
    const r = await runTurn(events, sid, prompt)
    const last = r.stats.at(-1)
    const t = performance.now()
    await fetch(`${BASE}/health`).then((x) => x.text())
    rows.push({
      turn,
      outcome: r.outcome,
      ms: r.elapsedMs,
      used: last?.used,
      rssMb: rssMb(pid),
      healthMs: Math.round(performance.now() - t),
      errors: r.errors,
    })
    if (r.outcome !== 'done' || r.errors.length) break
    await sleep(120)
  }
  const file = readSession(sid)
  const users = file.messages.filter((m) => m.role === 'user').map((m) => String(m.content))
  const acks = file.messages.filter((m) => m.role === 'assistant').map((m) => String(m.content))
  const missing = []
  const missingAcks = []
  for (let turn = 1; turn <= turns; turn += 1) {
    if (!users.some((u) => u.includes(`[[T:${turn}]]`))) missing.push(turn)
    if (!acks.some((a) => a.startsWith(`ACK#${turn}`))) missingAcks.push(turn)
  }
  events.close()
  const rss = rows.map((r) => r.rssMb)
  return {
    sid,
    turns: rows.length,
    done: rows.filter((r) => r.outcome === 'done').length,
    avgMs: Math.round(rows.reduce((s, r) => s + r.ms, 0) / rows.length),
    usedFirst: rows[0]?.used,
    usedLast: rows.at(-1)?.used,
    rssFirst: rss[0],
    rssLast: rss.at(-1),
    healthMaxMs: Math.max(...rows.map((r) => r.healthMs)),
    jsonl: {
      lines: file.lines.length,
      badLines: file.bad,
      messages: file.messages.length,
      blocks: file.blocks.length,
      missingUserTurns: missing,
      missingAckTurns: missingAcks,
    },
    rows,
  }
}

// ── S2: soft-threshold compaction blocks the next turn ─────────────────────
async function compact() {
  const events = await createEvents(0)
  const sid = await newSession('compact-soft')
  const r1 = await runTurn(events, sid, '[[T:1]] 你好')
  // 85% of 36000 = 30600 (soft), 90% = 32400 (hard): below the hard limit, so
  // the model summary — not the synchronous extractive pass — owns the fold.
  await post('/llm', { contextTokens: 36000 })
  const turns = []
  for (const turn of [2, 3, 4]) {
    const r = await runTurn(events, sid, `[[T:${turn}]] ${pad(turn)}`)
    turns.push({ turn, used: r.stats.at(-1)?.used, compressing: r.stats.at(-1)?.compressing })
  }
  const r5 = await runTurn(events, sid, '[[T:5]] ' + pad(5))
  const sawCompressing = await events
    .waitFor(
      (f) => scoped(f, sid) && f.event.type === 'context_stats' && f.event.compressing,
      5000,
      events.frames.length - 300,
    )
    .catch(() => null)
  const t6 = Date.now()
  const r6 = await runTurn(events, sid, '[[T:6]] ' + pad(6))
  const blocked = r6.stats.find((s) => s.blocking === true)
  const applied = r6.stats.find((s) => s.compressed === true && s.blocking === false)
  await sleep(600)
  const r7 = await runTurn(events, sid, '[[T:7]] [[CHECK]] 最早一条用户消息是什么？')
  await sleep(800)
  const file = readSession(sid)
  const userBlocks = file.blocks.filter((b) => b.kind === 'user').map((b) => String(b.text ?? ''))
  const missing = [1, 2, 3, 4, 5, 6, 7].filter(
    (n) => !userBlocks.some((t) => t.includes(`[[T:${n}]]`)),
  )
  events.close()
  return {
    sid,
    turn1Used: r1.stats.at(-1)?.used,
    turns,
    turn5Used: r5.stats.at(-1)?.used,
    summaryStarted: Boolean(sawCompressing),
    turn6: {
      outcome: r6.outcome,
      elapsedMs: r6.elapsedMs,
      firstTokenMs: r6.firstTokenMs,
      blockedForMs: blocked ? Date.now() - t6 : null,
      blockingFrame: blocked,
      applied,
      errors: r6.errors,
    },
    turn7Text: r7.text.slice(0, 120),
    jsonl: {
      lines: file.lines.length,
      messages: file.messages.length,
      blocks: file.blocks.length,
      userBlocks: userBlocks.length,
      missingUserBlocks: missing,
      summaryMessages: file.messages.filter(
        (m) =>
          m.role === 'user' &&
          (String(m.content).startsWith('[上下文压缩]') ||
            String(m.content).startsWith('[系统 — 上下文自动压缩]')),
      ).length,
    },
  }
}

// ── S3: interrupt a stream, and interrupt a run blocked on a summary ───────
async function interrupt() {
  const events = await createEvents(0)

  const sidA = await newSession('interrupt-stream')
  const fromA = events.frames.length
  await post('/run', { sessionId: sidA, prompt: '[[T:1]] [[SLOW]] 请慢慢输出' })
  await sleep(1500)
  const runningA = await getJson(`/run-state?sessionId=${sidA}`)
  const cancelA = Date.now()
  await post('/cancel', { sessionId: sidA })
  const endA = await events.waitFor(
    (f) => f.event.type === 'run_ended' && f.event.sessionId === sidA,
    15000,
    fromA,
  )
  // Measure the cancel latency at the moment the frame lands — reading the clock
  // in the returned object would also count the sleep and the next turn below.
  const cancelToEndA = Date.now() - cancelA
  const framesA = events.frames.slice(fromA)
  await sleep(900)
  const fileA = readSession(sidA)
  const afterA = await runTurn(events, sidA, '[[T:2]] after interrupt')

  // The next turn blocks on a background summary; cancelling it must abort the
  // summary too (visible in the fake endpoint's log as `aborted mode=summary`).
  const sidB = await newSession('interrupt-compact')
  await runTurn(events, sidB, '[[T:1]] hello')
  await post('/llm', { contextTokens: 36000 })
  for (const turn of [2, 3, 4, 5]) await runTurn(events, sidB, `[[T:${turn}]] ${pad(turn)}`)
  const fromB = events.frames.length
  await post('/run', { sessionId: sidB, prompt: '[[T:6]] 现在开始下一轮' })
  await sleep(1000)
  const runningB = await getJson(`/run-state?sessionId=${sidB}`)
  const cancelB = Date.now()
  await post('/cancel', { sessionId: sidB })
  const endB = await events.waitFor(
    (f) => f.event.type === 'run_ended' && f.event.sessionId === sidB,
    15000,
    fromB,
  )
  const cancelToEndB = Date.now() - cancelB
  const framesB = events.frames.slice(fromB)
  const afterB = await runTurn(events, sidB, '[[T:7]] after abort', { timeoutMs: 30000 })
  events.close()
  return {
    stream: {
      runningBeforeCancel: runningA.body?.run?.status,
      cancelToEndMs: cancelToEndA,
      outcome: endA.event.outcome,
      interrupted: framesA.find((f) => f.event.type === 'interrupted')?.event?.reason,
      partialChars: textOf(framesA).length,
      diskAssistantChars: fileA.messages
        .filter((m) => m.role === 'assistant')
        .map((m) => String(m.content).length),
      nextTurn: afterA.outcome,
    },
    blocked: {
      runningBeforeCancel: runningB.body?.run?.status,
      blockingSeen: framesB.some((f) => f.event.type === 'context_stats' && f.event.blocking),
      cancelToEndMs: cancelToEndB,
      outcome: endB.event.outcome,
      interrupted: framesB.find((f) => f.event.type === 'interrupted')?.event?.reason,
      blockingCleared: framesB.some(
        (f) => f.event.type === 'context_stats' && f.event.blocking === false,
      ),
      nextTurn: { outcome: afterB.outcome, ms: afterB.elapsedMs },
    },
  }
}

// ── S4: drop the SSE stream mid-run, reconnect with the cursor ─────────────
async function reconnect() {
  const events = await createEvents(0)
  const sid = await newSession('reconnect')
  const from = events.frames.length
  const t0 = Date.now()
  await post('/run', { sessionId: sid, prompt: '[[T:1]] [[SLOW]] 断线重连测试' })
  await sleep(2000)
  const beforeText = textOf(events.frames.slice(from))
  const disconnectedAtMs = Date.now() - t0
  const lastSeq = events.lastSeq
  events.close()
  await sleep(1000)
  const awayState = await getJson(`/run-state?sessionId=${sid}`)

  const probe = await createEvents(-1)
  const replayedOld = probe.frames.filter((f) => f.seq !== null && f.seq <= lastSeq)
  probe.close()

  const events2 = await createEvents(lastSeq)
  const firstSeq = events2.frames.find((f) => f.seq !== null)?.seq
  const end = await events2
    .waitFor((f) => f.event.type === 'run_ended' && f.event.sessionId === sid, 45000)
    .catch((e) => ({ event: { type: '__timeout', message: String(e) } }))
  const idx = CHUNK_IDX(beforeText + textOf(events2.frames))
  const allSeq = [...events.frames, ...events2.frames]
    .filter((f) => f.seq !== null)
    .map((f) => f.seq)
  const dupes = [...new Set(allSeq.filter((s, i) => allSeq.indexOf(s) !== i))]
  const gaps = []
  for (let i = 1; i < idx.length; i += 1)
    if (idx[i] !== idx[i - 1] + 1) gaps.push([idx[i - 1], idx[i]])
  events2.close()
  return {
    sid,
    disconnectedAtMs,
    cursorWas: lastSeq,
    runStateWhileAway: awayState.body?.run?.status,
    afterMinusOneReplayedOld: replayedOld.length,
    firstSeqAfterReconnect: firstSeq,
    outcome: end.event.outcome ?? end.event.type,
    chunks: idx.length,
    chunkGaps: gaps,
    lastChunk: idx.at(-1),
    duplicateSeqs: dupes,
  }
}

// ── S6: two conversations at once ──────────────────────────────────────────
async function parallel() {
  const events = await createEvents(0)
  const sidA = await newSession('parallel-A')
  const sidB = await newSession('parallel-B')
  const from = events.frames.length
  await post('/run', { sessionId: sidA, prompt: '[[T:A1]] [[SLOW]] 长任务' })
  await sleep(500)
  const busy = await post('/run', { sessionId: sidA, prompt: '[[T:A2]] should be rejected' })
  const rb = await runTurn(events, sidB, '[[T:B1]] 并行的另一条会话')
  const stateA = await getJson(`/run-state?sessionId=${sidA}`)
  await post('/cancel', { sessionId: sidA })
  const endA = await events.waitFor(
    (f) => f.event.type === 'run_ended' && f.event.sessionId === sidA,
    10000,
    from,
  )
  const framesSince = events.frames.slice(from)
  const afterA = await runTurn(events, sidA, '[[T:A3]] after cancel')
  const afterB = await runTurn(events, sidB, '[[T:B2]] [[CHECK]] after parallel')
  const turnsOf = (id) =>
    readSession(id)
      .messages.filter((m) => m.role === 'user')
      .map((m) => (String(m.content).match(/\[\[T:(A\d|B\d)\]\]/) ?? [])[1])
      .filter(Boolean)
  events.close()
  return {
    busyStatus: busy.status,
    busyCode: busy.body?.code,
    aRunningWhileB: stateA.body?.run?.status,
    bOutcome: rb.outcome,
    cancelOutcome: endA.event.outcome,
    interruptedSessions: framesSince
      .filter((f) => f.event.type === 'interrupted')
      .map((f) => f.event.sessionId),
    afterA: afterA.outcome,
    afterB: afterB.outcome,
    turnsA: turnsOf(sidA),
    turnsB: turnsOf(sidB),
  }
}

// ── S7: memory plateau + session churn ─────────────────────────────────────
async function memory({ turns = 60, churn = 30 } = {}) {
  const events = await createEvents(0)
  const pid = hostPid()
  const sid = await newSession('memory')
  const samples = [{ i: 0, rssMb: rssMb(pid) }]
  for (let i = 1; i <= turns; i += 1) {
    await runTurn(events, sid, `[[T:${i}]] 短消息 ${i}`)
    if (i % 10 === 0) samples.push({ i, rssMb: rssMb(pid) })
  }
  const churned = []
  for (let i = 1; i <= churn; i += 1) {
    const id = await newSession(`churn-${i}`)
    await runTurn(events, id, `[[T:${i}]] churn`)
    if (i % 10 === 0) churned.push({ i, rssMb: rssMb(pid) })
  }
  await sleep(500)
  events.close()
  return { samples, churned, finalRssMb: rssMb(pid) }
}

// ── S5: clean restart and hard crash (replaces the host process) ───────────
async function restart() {
  const events = await createEvents(0)
  const sid = await newSession('restart')
  await runTurn(events, sid, '[[T:1]] first')
  await runTurn(events, sid, '[[T:2]] second')
  const stateValue = JSON.stringify({ modelId: 'restart-probe' })
  await post('/state', { key: 'waw:desktop:session-models', value: stateValue })
  const oldInstance = (await getJson('/health')).body.instance
  events.close()

  const shutdown = await post('/shutdown')
  const cleanDown = await waitHostDown()
  startHost()
  const health1 = await waitHostUp()
  const stateAfter = await getJson('/state?key=waw%3Adesktop%3Asession-models')
  const sessionsAfter = await getJson('/sessions')
  const historyAfter = await getJson(`/sessions/history?id=${sid}&limit=200`)
  const events2 = await createEvents(0)
  const afterRestart = await runTurn(events2, sid, '[[T:3]] [[CHECK]] after restart')
  events2.close()

  // Hard crash mid-run: the JSONL must stay parseable and the stale run must be
  // repaired on the next boot.
  const events3 = await createEvents(0)
  await post('/run', { sessionId: sid, prompt: '[[T:4]] [[SLOW]] crash me' })
  await sleep(2500)
  const beforeCrash = await getJson(`/run-state?sessionId=${sid}`)
  const pid = hostPid()
  process.kill(pid, 'SIGKILL')
  const died = await waitHostDown(8000)
  const crashed = readSession(sid)
  events3.close()

  startHost()
  const health2 = await waitHostUp()
  await sleep(500)
  const log = readFileSync(`${STAB_LOG_DIR}/host.out`, 'utf8')
  const repaired = log
    .split('\n')
    .filter((l) => /repair|interrupted/i.test(l))
    .slice(-3)
  // The answer the killed run had written must survive the restart: promoted
  // into the transcript (and the model's history) by the boot repair, with the
  // draft itself gone so it cannot be promoted twice.
  const recovered = readSession(sid)
  // Only the crashed turn used [[SLOW]], so its marker identifies the partial.
  const partial = (text) => typeof text === 'string' && text.includes('SLOW-START#')
  const resumedAfterCrash = await post('/resume', { id: sid })
  const events4 = await createEvents(0)
  const afterCrash = await runTurn(events4, sid, '[[T:5]] [[CHECK]] after crash')
  const finalFile = readSession(sid)
  events4.close()
  return {
    cleanRestart: {
      shutdownStatus: shutdown.status,
      wentDown: cleanDown,
      instanceChanged: health1.instance !== oldInstance,
      appStateSurvived: stateAfter.body?.value === stateValue,
      sessionListed: (sessionsAfter.body?.sessions ?? []).some((s) => s.id === sid),
      historyBlocks: historyAfter.body?.total ?? historyAfter.body?.blocks?.length,
      nextTurn: afterRestart.outcome,
      nextText: afterRestart.text.slice(0, 90),
    },
    crash: {
      runBeforeCrash: beforeCrash.body?.run?.status,
      died,
      instanceAfterCrash: health2.instance,
      pidStillVisible: hostAlive(pid),
      jsonlParseErrors: crashed.bad,
      linesAfterCrash: crashed.lines.length,
      staleRunStatus: crashed.meta?.run,
      // What the kill left: the text streamed so far, kept as a draft — and
      // NOT yet a transcript line, which is what keeps a client that reloads
      // mid-run from drawing it twice.
      draftCharsAtCrash: crashed.draft?.length ?? 0,
      draftHeadAtCrash: crashed.draft?.slice(0, 36) ?? null,
      partialBlockBeforeRepair: crashed.blocks.some((b) => b.kind === 'text' && partial(b.text)),
      repairLog: repaired,
      // After the boot repair: promoted to a transcript line + assistant message.
      draftAfterRepair: recovered.draft,
      partialBlockRecovered: recovered.blocks.some((b) => b.kind === 'text' && partial(b.text)),
      partialNoteRecovered: recovered.blocks.some(
        (b) => b.kind === 'meta' && typeof b.text === 'string' && b.text.includes('部分回答'),
      ),
      partialInHistory: recovered.messages.some(
        (m) => m.role === 'assistant' && partial(m.content),
      ),
      resumeServesPartial: (resumedAfterCrash.body?.blocks ?? []).some(
        (b) => b.kind === 'text' && partial(b.text),
      ),
      nextTurnOutcome: afterCrash.outcome,
      finalTurns: finalFile.messages.filter((m) => m.role === 'user').length,
      finalDraft: finalFile.draft,
      // The turns that finished normally must each appear exactly once: a draft
      // that stayed behind (or a promotion that ran twice) would double them.
      answerCopies: finalFile.blocks.filter(
        (b) => b.kind === 'text' && (b.text ?? '').includes('ACK#1'),
      ).length,
      crashTurnCopies: finalFile.blocks.filter(
        (b) => b.kind === 'text' && (b.text ?? '').includes('SLOW-START#'),
      ).length,
    },
  }
}

/** Run order matters only for `restart`, which replaces the host process. */
const ALL = { soak, compact, interrupt, reconnect, parallel, memory, restart }

const wanted = process.argv.slice(2).filter((a) => !a.startsWith('-'))
const names = wanted.length ? wanted : Object.keys(ALL)
for (const name of names) {
  const fn = ALL[name]
  if (!fn) {
    console.error(`unknown scenario: ${name} (have: ${Object.keys(ALL).join(', ')})`)
    process.exit(2)
  }
  const started = Date.now()
  const result = await fn()
  console.log(`\n=== ${name} (${Date.now() - started} ms) ===`)
  console.log(JSON.stringify(result, null, 2))
}

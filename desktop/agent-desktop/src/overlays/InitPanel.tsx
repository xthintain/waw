import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isTuiHostConnected, probeTuiHost, tuiInitScan, tuiQueue } from '../agent/tui-bridge'
import type { TuiInitIoKind, TuiInitScan } from '../agent/tui-types'
import { buildInitPrompt, matchScanScope } from '../slash/init-instruction'
import { sessionOwnsRun, useDesktop } from '../store'

const KIND_LABEL: Record<TuiInitIoKind, string> = {
  read_file: '读文件',
  write_file: '写文件',
  network: '网络',
  db: '数据库',
  shell: '子进程',
}

const MODULE_PAGE = 120

/**
 * `/init` 的确认面板：先看宿主扫描出的抽样清单，再决定把哪些交给模型。
 *
 * 面板不自动开跑——扫描只读、便宜，但 prompt 会烧一轮模型。默认全选
 * （用户输入 `/init <部分>` 时只选匹配项），取消勾选任意分类或模块即可收窄。
 */
export function InitPanel() {
  const { state, session, dispatch, send } = useDesktop()
  const [scan, setScan] = useState<TuiInitScan | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [scope, setScope] = useState(state.dialogTopic ?? '')
  const [question, setQuestion] = useState('')
  const [checkedCategories, setCheckedCategories] = useState<Set<string>>(new Set())
  const [checkedModules, setCheckedModules] = useState<Set<string>>(new Set())
  const [showIo, setShowIo] = useState(false)
  const [moduleLimit, setModuleLimit] = useState(MODULE_PAGE)
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)

  const load = useCallback(async (scopeHint: string) => {
    setLoading(true)
    setError('')
    const ok = isTuiHostConnected() || (await probeTuiHost())
    if (!ok) {
      setError('TUI host 未连接（请先启动 pnpm --filter @waw/tui host）')
      setScan(null)
      setLoading(false)
      return
    }
    const result = await tuiInitScan({ depth: 2 })
    if (!result) {
      setError('扫描失败：host 拒绝或工作区不可读')
      setScan(null)
      setLoading(false)
      return
    }
    setScan(result)
    const matched = matchScanScope(result, scopeHint)
    const hasMatch = matched.categories.length + matched.modules.length > 0
    setCheckedCategories(
      new Set(hasMatch ? matched.categories : result.categories.map((c) => c.name)),
    )
    setCheckedModules(
      new Set(hasMatch ? matched.modules : result.modules.map((m) => m.path)),
    )
    setLoading(false)
  }, [])

  // Mount-only: the scope prefill is read once; later edits belong to the user.
  const initialScope = useRef(state.dialogTopic ?? '')
  useEffect(() => {
    void load(initialScope.current)
  }, [load])

  const visibleModules = useMemo(() => {
    if (!scan) return []
    return scan.modules.filter((module) =>
      scan.categories.some(
        (category) =>
          checkedCategories.has(category.name) &&
          module.path.startsWith(`${category.name}/`),
      ),
    )
  }, [scan, checkedCategories])

  const pickedModules = visibleModules.filter((module) => checkedModules.has(module.path))
  const pickedFiles = new Set(pickedModules.map((module) => module.path))
  const ioCounts = new Map<TuiInitIoKind, number>()
  for (const point of scan?.ioPoints ?? []) {
    if (!pickedFiles.has(point.file)) continue
    ioCounts.set(point.kind, (ioCounts.get(point.kind) ?? 0) + 1)
  }

  const toggleCategory = (name: string) => {
    setCheckedCategories((current) => {
      const next = new Set(current)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
    setNote('')
  }

  const toggleModule = (path: string) => {
    setCheckedModules((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
    setNote('')
  }

  const start = async () => {
    if (!scan) return
    const prompt = buildInitPrompt({
      scope,
      scan,
      selectedCategories: scan.categories
        .filter((category) => checkedCategories.has(category.name))
        .map((category) => category.name),
      selectedModules: [...pickedFiles],
      question,
    })
    setSending(true)
    setError('')
    try {
      if (sessionOwnsRun(state, session.id)) {
        const queued = await tuiQueue(prompt, session.id)
        if (!queued) {
          setError('当前会话在运行，且排队失败（host 未接受）')
          return
        }
        setNote('当前对话正在运行：/init 已排队，本轮结束后会交给模型。可关闭面板。')
        return
      }
      send(prompt)
      dispatch({ type: 'dialog', dialog: null })
    } finally {
      setSending(false)
    }
  }

  return (
    <section className="init-panel" data-testid="init-panel">
      <header className="init-head">
        <div>
          <h2 id="desk-dialog-title">初始化认知</h2>
          <p className="init-note">
            宿主只读扫描的抽样清单，可能过期。模型会再用 code::map / rg / read_file 复核。
            {scan?.truncated ? ' 本次扫描已截断，仅显示抽样。' : ''}
          </p>
        </div>
        <button type="button" className="btn ghost" onClick={() => void load(scope)}>
          重新扫描
        </button>
      </header>

      {loading ? <p className="init-empty">正在扫描工作区…</p> : null}
      {error ? <p className="init-error">{error}</p> : null}
      {note ? <p className="init-info">{note}</p> : null}

      {scan ? (
        <>
          <div className="init-body">
            <aside className="init-cats" aria-label="分类">
              <h3>分类</h3>
              {scan.categories.map((category) => (
                <label key={category.name} className="init-cat">
                  <input
                    type="checkbox"
                    checked={checkedCategories.has(category.name)}
                    onChange={() => toggleCategory(category.name)}
                  />
                  <span className="init-cat-name">{category.name}</span>
                  <span className="init-cat-count">{category.files}</span>
                </label>
              ))}
            </aside>

            <div className="init-modules">
              <h3>
                模块 <span className="init-muted">已选 {pickedFiles.size}</span>
              </h3>
              {visibleModules.length === 0 ? (
                <p className="init-empty">没有可用的分类。勾选左侧分类后重试。</p>
              ) : (
                <>
                  <ul>
                    {visibleModules.slice(0, moduleLimit).map((module) => (
                      <li key={module.path}>
                        <label className="init-module">
                          <input
                            type="checkbox"
                            checked={checkedModules.has(module.path)}
                            onChange={() => toggleModule(module.path)}
                          />
                          <span className="init-module-path">
                            {module.path}
                            {module.entry ? <b className="init-entry">entry</b> : null}
                          </span>
                          <span className="init-chips">
                            {module.exports.slice(0, 6).map((name) => (
                              <i key={name}>{name}</i>
                            ))}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  {visibleModules.length > moduleLimit ? (
                    <button
                      type="button"
                      className="btn ghost init-more"
                      onClick={() => setModuleLimit((limit) => limit + MODULE_PAGE)}
                    >
                      再显示 {Math.min(MODULE_PAGE, visibleModules.length - moduleLimit)} 个
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </div>

          <div className="init-io">
            <button type="button" className="init-io-toggle" onClick={() => setShowIo((v) => !v)}>
              {showIo ? '收起' : '展开'}关键读写点
            </button>
            {[...ioCounts.entries()].map(([kind, count]) => (
              <span key={kind} className="init-chip" data-kind={kind}>
                {KIND_LABEL[kind]} {count}
              </span>
            ))}
            {ioCounts.size === 0 ? <span className="init-muted">所选模块未识别到读写点</span> : null}
            {showIo ? (
              <ul className="init-io-list">
                {scan.ioPoints
                  .filter((point) => pickedFiles.has(point.file))
                  .map((point) => (
                    <li key={`${point.file}:${point.line}`}>
                      <code>
                        {point.file}:{point.line}
                      </code>
                      <span>{point.snippet}</span>
                    </li>
                  ))}
              </ul>
            ) : null}
          </div>

          <div className="init-fields">
            <label className="init-field">
              <span>关注范围</span>
              <input
                value={scope}
                placeholder="例如：会话 memory 的写入链路"
                onChange={(event) => setScope(event.target.value)}
              />
            </label>
            <label className="init-field init-field-grow">
              <span>补充问题</span>
              <input
                value={question}
                placeholder="可选：最想知道的那一两个问题"
                onChange={(event) => setQuestion(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void start()
                }}
              />
            </label>
          </div>
        </>
      ) : null}

      <footer className="init-foot">
        <span className="init-muted">
          {sessionOwnsRun(state, session.id) ? '当前对话在运行，提交会排队' : '提交后开始一轮模型回复'}
        </span>
        <button type="button" className="btn ghost" onClick={() => dispatch({ type: 'dialog', dialog: null })}>
          取消
        </button>
        <button
          type="button"
          className="btn solid"
          disabled={!scan || sending || note !== ''}
          onClick={() => void start()}
        >
          {sending ? '提交中…' : note ? '已排队' : '开始认知'}
        </button>
      </footer>
    </section>
  )
}

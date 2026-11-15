import { useCallback, useEffect, useRef, useState } from 'react'
import { tuiFetchSpecIndex, tuiReadSpec } from '../agent/tui-host-api'
import type { TuiSpecArtifact, TuiSpecFeature, TuiSpecSummary } from '../agent/tui-types'
import { useDesktop } from '../store'

/**
 * The spec-kit index, rendered from `/spec/index` on the TUI host.
 *
 * Read-only on purpose: the model writes artifacts through the per-capability
 * `spec::*` tools and the user through an editor. This view answers "what
 * exists, how big is it, which
 * sections does it have" — the same map the model gets — and opens one section
 * at a time so the panel never loads a whole plan into the page.
 */
function stageLabel(stage: string): string {
  switch (stage) {
    case 'specify':
      return '写规格'
    case 'clarify':
      return '消歧'
    case 'plan':
      return '技术计划'
    case 'tasks':
      return '任务拆分'
    case 'analyze':
      return '一致性分析'
    case 'implement':
      return '实现'
    case 'verify':
      return '验收'
    default:
      return stage
  }
}

function sizeLabel(tokens: number): string {
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens)
}

export function SpecIndex() {
  const { state } = useDesktop()
  // Spec artifacts belong to the conversation's own workspace. Without this the
  // panel read the host's start directory and showed another repo's features.
  const sessionId = state.activeSessionId
  const [features, setFeatures] = useState<TuiSpecSummary[] | null>(null)
  const [open, setOpen] = useState(false)
  const [loadedId, setLoadedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<TuiSpecFeature | null>(null)
  const [artifact, setArtifact] = useState<string | null>(null)
  const [section, setSection] = useState<string | null>(null)
  const [preview, setPreview] = useState<string>('')
  const [error, setError] = useState('')
  const previewRef = useRef<HTMLPreElement>(null)

  // The index scrolls inside a bounded box; opening a section must show it
  // rather than grow the panel under the composer.
  useEffect(() => {
    if (!preview) return
    previewRef.current?.scrollIntoView({ block: 'nearest' })
  }, [preview])

  const load = useCallback(async () => {
    const index = await tuiFetchSpecIndex(undefined, sessionId)
    if (!index) {
      setFeatures([])
      setError('宿主未连接、spec 模块已关闭，或该会话是远端工作区')
      return
    }
    setFeatures('features' in index ? index.features : [])
    setError('')
  }, [sessionId])

  useEffect(() => {
    if (!open) return
    void load()
  }, [open, load])

  const openFeature = async (id: string) => {
    if (loadedId === id) {
      setLoadedId(null)
      setDetail(null)
      setArtifact(null)
      setSection(null)
      setPreview('')
      return
    }
    const index = await tuiFetchSpecIndex(id, sessionId)
    if (!index || !('artifacts' in index)) {
      setError('读取规格索引失败')
      return
    }
    setLoadedId(id)
    setDetail(index)
    setArtifact(null)
    setSection(null)
    setPreview('')
    setError('')
  }

  const openSection = async (item: TuiSpecArtifact, anchor: string) => {
    if (!loadedId) return
    if (section === anchor && artifact === item.id) {
      setSection(null)
      setPreview('')
      return
    }
    const result = await tuiReadSpec({
      feature: loadedId,
      artifact: item.id,
      section: anchor,
      sessionId,
    })
    if (!result) {
      setError('读取该节失败')
      return
    }
    setArtifact(item.id)
    setSection(anchor)
    setPreview(result.text)
    setError('')
  }

  return (
    <section className="spec-index" data-testid="spec-index">
      <button
        type="button"
        className="plan-toggle"
        onClick={() => setOpen((value) => !value)}
        title={open ? '收起规格索引' : '展开规格索引（specs/）'}
      >
        {open ? '▾' : '▸'} 规格索引
        {features && features.length > 0 ? ` · ${features.length}` : ''}
      </button>

      {open ? (
        <div className="spec-body">
          {error ? <p className="plan-error">{error}</p> : null}
          {features && features.length === 0 && !error ? (
            <p className="plan-empty">还没有 feature；让模型用 spec::new 建一个。</p>
          ) : null}

          <ul className="spec-features">
            {(features ?? []).map((feature) => (
              <li key={feature.id}>
                <button
                  type="button"
                  className="spec-feature"
                  onClick={() => void openFeature(feature.id)}
                  title={feature.dir}
                >
                  <span className="spec-caret" aria-hidden>
                    {loadedId === feature.id ? '▾' : '▸'}
                  </span>
                  <span className="spec-feature-id">{feature.id}</span>
                  <span className="spec-feature-title">{feature.title}</span>
                  <span className="spec-stage" data-stage={feature.stage}>
                    {stageLabel(feature.stage)}
                  </span>
                  <span className="spec-meta">
                    {feature.artifactCount} 件 · {sizeLabel(feature.tokens)}
                  </span>
                </button>

                {loadedId === feature.id && detail ? (
                  <ul className="spec-artifacts">
                    {detail.artifacts.map((item) => (
                      <li key={item.id}>
                        <div className="spec-artifact-row">
                          <span className="spec-artifact-id">{item.id}</span>
                          <span className="spec-meta">
                            {item.sections ? `${item.sections.length} 节 · ` : ''}
                            {sizeLabel(item.tokens)}
                          </span>
                        </div>
                        {item.sections ? (
                          <ul className="spec-sections">
                            {item.sections.map((entry) => (
                              <li key={entry.anchor}>
                                <button
                                  type="button"
                                  className="spec-section"
                                  data-active={
                                    artifact === item.id && section === entry.anchor
                                      ? 'true'
                                      : 'false'
                                  }
                                  onClick={() => void openSection(item, entry.anchor)}
                                  title={entry.anchor}
                                >
                                  {entry.title}
                                  <span className="spec-meta">{entry.chars}</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="spec-meta">
                            {(item.files ?? []).join(' · ') || '目录为空'}
                          </p>
                        )}
                      </li>
                    ))}
                    {detail.artifacts.length === 0 ? (
                      <li className="plan-empty">该 feature 还没有产物</li>
                    ) : null}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>

          {preview ? (
            <pre className="spec-preview" data-testid="spec-preview" ref={previewRef}>
              {preview}
            </pre>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

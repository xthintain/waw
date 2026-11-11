// ChatPage：sessionId 与 ui.store activeSessionId 对齐
import { useState } from 'react'
import type { AttachmentRef } from '@waw/shared-types'
import { AuthImage } from '../components/AuthImage'
import { ChatCanvas } from '../components/chat/ChatCanvas'
import { ChatInput } from '../components/chat/ChatInput'
import { ChatModelControls } from '../components/chat/ChatModelControls'
import { ChatMainStage } from '../components/chat/PresentPanel'
import { ChatStatusBar } from '../components/chat/ChatStatusBar'
import { ContextCompactingStrip } from '../components/chat/ContextCompactingStrip'
import { GoalStatusBar } from '../components/chat/GoalStatusBar'
import { PlanPanel } from '../components/chat/PlanPanel'
import { PlanSendConfirmModal } from '../components/chat/PlanSendConfirmModal'
import { SchedulesPanel } from '../components/chat/SchedulesPanel'
import { SessionRemoteBind } from '../components/chat/SessionRemoteBind'
import { WorkflowRunRail } from '../components/chat/workflow-run-rail'
import { useAgentChatSession } from '../hooks/use-agent-chat-session'
import { isPlanActiveForSendConfirm } from '../lib/slash/plan-store'
import { useUiStore } from '../stores/ui.store'

export function ChatPage() {
  const [schedulesOpen, setSchedulesOpen] = useState(false)
  const {
    user,
    logout,
    refreshSession,
    selectedAgentId,
    setView,
    activeSessionId,
    sessionIdRef,
    llm,
    slashResources,
    sessionLoading,
    runStatus,
    setRunStatus,
    boundRemoteTargetId,
    setBoundRemoteTargetId,
    connected,
    connError,
    busy,
    activeRequestId,
    activePlan,
    planConfirmOpen,
    setPlanConfirmOpen,
    planConfirmResolver,
    checkpoint,
    pendingFiles,
    setPendingFiles,
    uploadProg,
    onWorkflowTerminal,
    loadOlderHistory,
    onGoalControl,
    onPlanControl,
    confirmPlanBeforeSend,
    sendRun,
    sendQueue,
    onSystemNotice,
    onPickFiles,
    interrupt,
    regenerate,
    resume,
    acknowledgePlanSendConfirm,
    clearPlanSendAck,
    canRegenerate,
  } = useAgentChatSession()

  return (
    <div
      className="chat-shell"
      onDragOver={(e) => {
        e.preventDefault()
      }}
      onDrop={(e) => {
        e.preventDefault()
        if (e.dataTransfer.files?.length) {
          void onPickFiles(e.dataTransfer.files)
        }
      }}
    >
      <header className="chat-chrome">
        <h2 className="chat-chrome-title">
          聊天{' '}
          <span className="font-normal text-[var(--color-ink-muted)]">· {selectedAgentId}</span>
        </h2>
        <div className="chat-chrome-meta">
          <span className="inline-flex items-center gap-1.5">
            <span className="chat-conn-dot" data-on={connected} aria-hidden />
            {connected ? '已连接' : connError ? connError : '连接中…'}
          </span>
          <span className="hidden sm:inline">{user?.email}</span>
          {!connected && connError ? (
            <button
              type="button"
              className="underline"
              onClick={() => {
                void (async () => {
                  try {
                    await refreshSession()
                  } catch {
                    logout()
                  }
                })()
              }}
            >
              重试
            </button>
          ) : null}
          <button type="button" onClick={logout} className="underline">
            登出
          </button>
        </div>
      </header>

      <div className="chat-toolbar">
        <ChatModelControls
          loading={llm.loading}
          loadError={llm.loadError}
          options={llm.options}
          selected={llm.selected}
          selectedModelId={llm.selectedModelId}
          reasoningEffort={llm.reasoningEffort}
          reasoningOptions={llm.reasoningOptions}
          onModelChange={llm.selectModel}
          onReasoningChange={llm.selectReasoning}
          onRetry={llm.reload}
          disabled={busy}
        />
        <SessionRemoteBind
          sessionId={activeSessionId ?? sessionIdRef.current}
          remoteTargetId={boundRemoteTargetId}
          disabled={busy}
          onBound={(id) => {
            setBoundRemoteTargetId(id)
            setRunStatus((s) =>
              s
                ? {
                    ...s,
                    remoteLabel: id ?? undefined,
                    remoteStatus: id ? 'connecting' : undefined,
                  }
                : {
                    usedTokens: 0,
                    limitTokens: llm.selected?.model.contextTokens ?? 0,
                    thresholdTokens: llm.selected?.model.compressThresholdTokens ?? 0,
                    compressed: false,
                    elapsedMs: 0,
                    running: false,
                    remoteLabel: id ?? undefined,
                    remoteStatus: id ? 'connecting' : undefined,
                  },
            )
          }}
        />
      </div>

      <ChatStatusBar status={runStatus} />

      <GoalStatusBar
        sessionId={activeSessionId ?? sessionIdRef.current}
        onResume={() => onGoalControl({ action: 'resume', message: '已恢复 /goal 续跑' })}
        onConfirm={() => onGoalControl({ action: 'confirm', message: '已同意目标，开始推进' })}
      />

      <PlanPanel
        plan={activePlan}
        sessionId={activeSessionId ?? sessionIdRef.current}
        onPlanControl={onPlanControl}
      />

      <ChatMainStage>
        <ChatCanvas
          sessionLoading={sessionLoading}
          onLoadOlder={loadOlderHistory}
          onRegenerateLast={canRegenerate ? regenerate : undefined}
        />
      </ChatMainStage>

      {checkpoint && !busy && (
        <div className="flex items-center justify-between border-t border-[var(--color-line)] bg-[var(--color-warn-soft)] px-3 py-2 text-sm">
          <span className="text-[var(--color-warn)]">断点 · {checkpoint.status}</span>
          <button
            type="button"
            onClick={resume}
            className="rounded-md bg-[var(--color-warn)] px-3 py-1 text-white"
          >
            继续
          </button>
        </div>
      )}

      {planConfirmOpen && isPlanActiveForSendConfirm(activePlan) && activePlan ? (
        <PlanSendConfirmModal
          plan={activePlan}
          onCancel={() => {
            setPlanConfirmOpen(false)
            planConfirmResolver.current?.(false)
            planConfirmResolver.current = null
          }}
          onContinue={() => {
            acknowledgePlanSendConfirm(activePlan)
            setPlanConfirmOpen(false)
            planConfirmResolver.current?.(true)
            planConfirmResolver.current = null
          }}
          onClearAndContinue={() => {
            clearPlanSendAck()
            onPlanControl({ action: 'clear', message: '已清除 Plan' })
            setPlanConfirmOpen(false)
            planConfirmResolver.current?.(true)
            planConfirmResolver.current = null
          }}
        />
      ) : null}

      <WorkflowRunRail
        sessionId={activeSessionId ?? sessionIdRef.current}
        onRunTerminal={onWorkflowTerminal}
      />

      {schedulesOpen ? (
        <SchedulesPanel
          sessionId={activeSessionId ?? sessionIdRef.current}
          onClose={() => setSchedulesOpen(false)}
        />
      ) : null}

      <div className="chat-composer">
        <div className="chat-composer-inner">
          <ContextCompactingStrip status={runStatus} />
          {(pendingFiles.length > 0 || uploadProg) && (
            <div className="mb-2 rounded-lg border border-[var(--color-line)] bg-[var(--color-panel)] px-2.5 py-2 text-sm">
              {uploadProg && (
                <div
                  className={
                    uploadProg.phase === 'error'
                      ? 'mb-1.5 text-[var(--color-danger)]'
                      : 'mb-1.5 text-[var(--color-ink-muted)]'
                  }
                >
                  {uploadProg.phase === 'error' ? '⚠ ' : ''}上传 {uploadProg.filename}
                  {uploadProg.phase === 'error'
                    ? ` 失败：${uploadProg.error ?? '未知错误'}`
                    : ` · ${uploadProg.phase}${
                        uploadProg.total
                          ? ` ${Math.min(100, Math.round((uploadProg.loaded / uploadProg.total) * 100))}%`
                          : ''
                      }`}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {pendingFiles.map((a) => (
                  <span
                    key={a.id}
                    className="group inline-flex items-center gap-1 rounded-lg border border-[var(--color-line)] bg-[var(--color-panel)] p-1 pr-2"
                  >
                    {a.contentType.startsWith('image/') && a.thumbUrl ? (
                      <AuthImage
                        src={a.thumbUrl}
                        alt={a.filename}
                        className="h-16 w-16 rounded object-cover"
                      />
                    ) : (
                      <AttachmentChip a={a} />
                    )}
                    <button
                      type="button"
                      className="text-[var(--color-ink-muted)] hover:text-[var(--color-danger)]"
                      title="移除"
                      onClick={() => setPendingFiles((p) => p.filter((x) => x.id !== a.id))}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}
          <ChatInput
            key={activeSessionId ?? sessionIdRef.current ?? 'new'}
            busy={busy}
            connected={connected}
            pendingFiles={pendingFiles}
            uploadProg={uploadProg}
            onPickFiles={onPickFiles}
            onSubmit={sendRun}
            onQueue={sendQueue}
            onInterrupt={interrupt}
            canRegenerate={
              canRegenerate &&
              Boolean(
                (activeSessionId && activeSessionId !== 'new') ||
                (sessionIdRef.current && sessionIdRef.current !== 'new'),
              )
            }
            onRegenerate={regenerate}
            activeRequestId={activeRequestId}
            resources={slashResources}
            sessionId={activeSessionId ?? sessionIdRef.current}
            onSlashPanel={(panel, tab) => {
              if (panel === 'plugins') {
                const filter = tab === 'skill' || tab === 'mcp' || tab === 'plugin' ? tab : 'all'
                useUiStore.getState().setPluginHubFilter(filter)
                setView('plugins')
              } else {
                setView('workflows')
              }
            }}
            onSystemNotice={onSystemNotice}
            onOpenSchedules={() => setSchedulesOpen(true)}
            onGoalControl={onGoalControl}
            onPlanControl={onPlanControl}
            onConfirmPlanBeforeSend={confirmPlanBeforeSend}
          />
        </div>
      </div>
    </div>
  )
}

function AttachmentChip({ a, dark }: { a: AttachmentRef; dark?: boolean }) {
  const isImg = a.contentType.startsWith('image/')
  return (
    <a
      href={a.url}
      target="_blank"
      rel="noreferrer"
      className={
        dark
          ? 'chat-attach-chip chat-attach-chip--on-user'
          : 'chat-attach-chip chat-attach-chip--on-assistant'
      }
    >
      {isImg && a.thumbUrl ? (
        <AuthImage src={a.thumbUrl} alt={a.filename} className="h-8 w-8 rounded object-cover" />
      ) : (
        <span>📄</span>
      )}
      <span className="max-w-[120px] truncate">{a.filename}</span>
    </a>
  )
}

// 工程树节点对话画布：独立 Composer / 功能弹窗，不复用工作区 ChatPage 工具栏。
import { useCallback, useRef, useState } from 'react'
import type { Attachment } from '@waw/shared-types'
import { AuthImage } from '../AuthImage'
import { ChatCanvas } from '../chat/ChatCanvas'
import { ChatMainStage } from '../chat/PresentPanel'
import { GoalStatusBar } from '../chat/GoalStatusBar'
import { PlanSendConfirmModal } from '../chat/PlanSendConfirmModal'
import { SchedulesPanel } from '../chat/SchedulesPanel'
import { useAgentChatSession } from '../../hooks/use-agent-chat-session'
import { isPlanActiveForSendConfirm } from '../../lib/slash/plan-store'
import { TreeChatMoreSheet } from './TreeChatMoreSheet'
import { TreeComposer } from './TreeComposer'

export function TreeConversationChat() {
  const [moreOpen, setMoreOpen] = useState(false)
  const [schedulesOpen, setSchedulesOpen] = useState(false)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const closeMore = useCallback(() => setMoreOpen(false), [])
  const openMore = useCallback(() => setMoreOpen(true), [])
  const {
    user,
    logout,
    refreshSession,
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
    activeSessionId,
    sessionIdRef,
    activePlan,
    planConfirmOpen,
    setPlanConfirmOpen,
    planConfirmResolver,
    checkpoint,
    pendingFiles,
    setPendingFiles,
    uploadProg,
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

  const sessionId = activeSessionId ?? sessionIdRef.current

  return (
    <div
      className="g-chat"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        if (e.dataTransfer.files?.length) void onPickFiles(e.dataTransfer.files)
      }}
    >
      <ChatMainStage>
        <ChatCanvas
          sessionLoading={sessionLoading}
          onLoadOlder={loadOlderHistory}
          onRegenerateLast={canRegenerate ? regenerate : undefined}
          regenerateLabel="刷新"
          regenerateWhenIdle
          regenerateClassName="g-refresh"
        />
      </ChatMainStage>

      {checkpoint && !busy ? (
        <div className="g-chat__resume">
          <span>断点 · {checkpoint.status}</span>
          <button type="button" onClick={resume}>
            继续
          </button>
        </div>
      ) : null}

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

      <div className="g-chat__dock">
        <GoalStatusBar
          sessionId={sessionId}
          onResume={() => onGoalControl({ action: 'resume', message: '已恢复 /goal 续跑' })}
          onConfirm={() => onGoalControl({ action: 'confirm', message: '已同意目标，开始推进' })}
        />
        {pendingFiles.length > 0 || uploadProg ? (
          <div className="g-chat__files">
            {uploadProg ? (
              <p>
                {uploadProg.phase === 'error' ? '上传失败 ' : '上传 '}
                {uploadProg.filename}
                {uploadProg.phase === 'error' ? `：${uploadProg.error ?? ''}` : ''}
              </p>
            ) : null}
            <div className="g-chat__file-row">
              {pendingFiles.map((a) => (
                <PendingFileChip
                  key={a.id}
                  a={a}
                  onRemove={() => setPendingFiles((p) => p.filter((x) => x.id !== a.id))}
                />
              ))}
            </div>
          </div>
        ) : null}
        <TreeComposer
          key={sessionId ?? 'new'}
          busy={busy}
          connected={connected}
          pendingFiles={pendingFiles}
          onPickFiles={onPickFiles}
          onSubmit={sendRun}
          onQueue={sendQueue}
          onInterrupt={interrupt}
          resources={slashResources}
          sessionId={sessionId}
          onSlashPanel={(panel) => {
            if (panel === 'plugins') setMoreOpen(true)
          }}
          onSystemNotice={onSystemNotice}
          onOpenSchedules={() => setSchedulesOpen(true)}
          onGoalControl={onGoalControl}
          onPlanControl={onPlanControl}
          onConfirmPlanBeforeSend={confirmPlanBeforeSend}
          modelLoading={llm.loading}
          modelError={llm.loadError ?? null}
          modelOptions={llm.options}
          selectedModelId={llm.selectedModelId}
          reasoningEffort={llm.reasoningEffort}
          reasoningOptions={llm.reasoningOptions}
          onModelChange={llm.selectModel}
          onReasoningChange={llm.selectReasoning}
          onRetryModels={llm.reload}
          onOpenMore={openMore}
          moreButtonRef={moreButtonRef}
          modelDisabled={busy}
        />
      </div>

      <TreeChatMoreSheet
        open={moreOpen}
        onClose={closeMore}
        sessionId={sessionId}
        runStatus={runStatus}
        remoteTargetId={boundRemoteTargetId}
        onRemoteBound={(id) => {
          setBoundRemoteTargetId(id)
          setRunStatus((s) =>
            s
              ? { ...s, remoteLabel: id ?? undefined, remoteStatus: id ? 'connecting' : undefined }
              : s,
          )
        }}
        connected={connected}
        connError={connError}
        onRetryConnection={() => {
          void refreshSession().catch(() => logout())
        }}
        email={user?.email}
        onLogout={logout}
        disabled={busy}
        anchorRef={moreButtonRef}
      />

      {schedulesOpen ? (
        <SchedulesPanel sessionId={sessionId} onClose={() => setSchedulesOpen(false)} />
      ) : null}
    </div>
  )
}

function PendingFileChip({ a, onRemove }: { a: Attachment; onRemove: () => void }) {
  return (
    <span className="g-chat__chip">
      {a.contentType.startsWith('image/') && a.thumbUrl ? (
        <AuthImage src={a.thumbUrl} alt={a.filename} className="h-10 w-10 rounded object-cover" />
      ) : (
        <span>📄 {a.filename}</span>
      )}
      <button type="button" onClick={onRemove} aria-label={`移除 ${a.filename}`}>
        ×
      </button>
    </span>
  )
}

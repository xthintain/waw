import { useEffect, useState } from 'react'
import type { WorkspaceProject } from '@waw/shared-types'
import { Modal } from '../ui/Modal'
import { DirectoryPicker } from '../DirectoryPicker'

export type WorkspaceProjectFormValues = {
  name: string
  primaryRoot: string
  extraRoots: string[]
}

function extrasToText(roots: string[]): string {
  return roots.join('\n')
}

function textToExtras(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function defaultNameFromRoot(root: string): string {
  // / 与 \ 都能拆：Windows 路径 `D:\work\repo` 不能整串当名字。
  // 自己求末段而不是复用 fsPathName：后者的 'project' 是「没有末段」的哨兵，
  // 真实目录名就叫 project 时（`D:\work\project`）不能误当成空路径。
  const segments = root
    .trim()
    .replace(/[\\/]+$/, '')
    .split(/[\\/]+/)
    .filter(Boolean)
  return segments[segments.length - 1] || '项目'
}

/** 新建 / 编辑项目根（对话归属该根目录） */
export function WorkspaceProjectModal({
  mode,
  initial,
  defaultPrimaryRoot,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  mode: 'create' | 'edit'
  initial?: WorkspaceProject | null
  /** 新建时预填 primary（通常来自全局默认根） */
  defaultPrimaryRoot?: string
  busy?: boolean
  error?: string | null
  onClose: () => void
  onSubmit: (values: WorkspaceProjectFormValues) => void | Promise<void>
}) {
  const [name, setName] = useState('')
  const [primaryRoot, setPrimaryRoot] = useState('')
  const [extrasText, setExtrasText] = useState('')
  const [nameTouched, setNameTouched] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)

  useEffect(() => {
    if (mode === 'edit' && initial) {
      setName(initial.name)
      setPrimaryRoot(initial.primaryRoot)
      setExtrasText(extrasToText(initial.extraRoots))
      setNameTouched(true)
      return
    }
    const root = defaultPrimaryRoot?.trim() || ''
    setPrimaryRoot(root)
    setName(root ? defaultNameFromRoot(root) : '项目')
    setExtrasText('')
    setNameTouched(false)
  }, [mode, initial, defaultPrimaryRoot])

  function submit(): void {
    const primary = primaryRoot.trim()
    if (!primary) return
    void onSubmit({
      name: name.trim() || defaultNameFromRoot(primary),
      primaryRoot: primary,
      extraRoots: textToExtras(extrasText),
    })
  }

  return (
    <Modal
      title={mode === 'create' ? '添加项目根' : '编辑项目根'}
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm text-gray-700 hover:bg-gray-50"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-50"
            disabled={busy || !primaryRoot.trim()}
            onClick={submit}
          >
            {busy ? '保存中…' : mode === 'create' ? '创建' : '保存'}
          </button>
        </div>
      }
    >
      <DirectoryPicker
        open={pickerOpen}
        initialPath={primaryRoot}
        title="选择工作区目录"
        onClose={() => setPickerOpen(false)}
        onConfirm={(p) => {
          setPrimaryRoot(p)
          if (!nameTouched) setName(defaultNameFromRoot(p))
          setPickerOpen(false)
        }}
      />

      <div className="space-y-4 text-sm">
        {error ? (
          <p
            className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700"
            role="alert"
          >
            {error}
          </p>
        ) : null}
        <label className="block">
          <span className="mb-1 block font-medium text-gray-800">工作区根目录</span>
          <div className="flex gap-2">
            <input
              className="min-w-0 flex-1 rounded-lg border border-gray-200 px-3 py-2 font-mono text-xs text-gray-900 outline-none focus:border-sky-400"
              value={primaryRoot}
              onChange={(e) => {
                const next = e.target.value
                setPrimaryRoot(next)
                if (!nameTouched) setName(defaultNameFromRoot(next.trim()))
              }}
              placeholder="/absolute/path/to/project"
            />
            <button
              type="button"
              className="shrink-0 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-sky-700 hover:bg-sky-50"
              onClick={() => setPickerOpen(true)}
            >
              浏览…
            </button>
          </div>
        </label>
        <label className="block">
          <span className="mb-1 block font-medium text-gray-800">工作区名称</span>
          <input
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-gray-900 outline-none focus:border-sky-400"
            value={name}
            onChange={(e) => {
              setNameTouched(true)
              setName(e.target.value)
            }}
            placeholder="默认取根目录文件夹名"
          />
        </label>
        <label className="block">
          <span className="mb-1 block font-medium text-gray-800">额外可读写根</span>
          <textarea
            className="min-h-[88px] w-full rounded-lg border border-gray-200 px-3 py-2 font-mono text-xs text-gray-900 outline-none focus:border-sky-400"
            value={extrasText}
            onChange={(e) => setExtrasText(e.target.value)}
            placeholder="每行一个绝对路径，或用逗号分隔"
          />
        </label>
      </div>
    </Modal>
  )
}

// 设置 → 外观与壁纸：字号/字体、整页缩放。
import { useAppSettings, bumpUiZoom, resetUiZoom } from '../../settings/app-settings'
import { FONT_FAMILY_OPTIONS, FONT_SIZE_OPTIONS, UI_ZOOM_STEP } from '../../settings/typography'
import type { SettingsField } from '../../plugin/types'
import { FieldRow, readAppValue, Section, writeAppValue } from './SettingsRow'

const TYPOGRAPHY_FIELDS: SettingsField[] = [
  {
    kind: 'segmented',
    id: 'fontSize',
    label: '文字大小',
    description: '界面正文字号（聊天、侧栏、设置）',
    options: FONT_SIZE_OPTIONS,
    default: 'md',
  },
  {
    kind: 'select',
    id: 'fontFamily',
    label: '文字类型',
    description: '界面正文字体；等宽适合偏代码阅读',
    options: FONT_FAMILY_OPTIONS,
    default: 'default',
  },
]

function ZoomRow({ zoom }: { zoom: number }) {
  const percent = Math.round(zoom * 100)
  return (
    <div className="settings-row">
      <div className="settings-row-copy">
        <span className="settings-row-label">界面缩放</span>
        <span className="settings-row-note">整页缩放；也可 Ctrl+Shift+＋ / −</span>
      </div>
      <div className="settings-row-control zoom-control" role="group" aria-label="界面缩放">
        <button
          type="button"
          className="zoom-btn"
          aria-label="缩小"
          onClick={() => bumpUiZoom(-UI_ZOOM_STEP)}
        >
          −
        </button>
        <span className="zoom-value" aria-live="polite">
          {percent}%
        </span>
        <button
          type="button"
          className="zoom-btn"
          aria-label="放大"
          onClick={() => bumpUiZoom(UI_ZOOM_STEP)}
        >
          ＋
        </button>
        <button type="button" className="btn ghost zoom-reset" onClick={() => resetUiZoom()}>
          重置
        </button>
      </div>
    </div>
  )
}

export function TypographyPanel() {
  const [app, patchApp] = useAppSettings()
  return (
    <Section title="外观与壁纸">
      {TYPOGRAPHY_FIELDS.map((field) => (
        <FieldRow
          key={field.id}
          field={field}
          value={readAppValue(app, field.id)}
          onChange={(value) => writeAppValue(patchApp, field.id, value)}
        />
      ))}
      <ZoomRow zoom={app.uiZoom} />
      <p className="settings-row-note settings-typo-hint">
        快捷键：Ctrl+Shift+＋ 放大 · Ctrl+Shift+− 缩小 · Ctrl+Shift+0 重置
      </p>
    </Section>
  )
}

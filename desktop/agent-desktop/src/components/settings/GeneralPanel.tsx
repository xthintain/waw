// 设置 → 通用：外观/推理强度/工具卡样式，以及聊天区背景。
import { useDesktop } from '../../store'
import { useAppSettings } from '../../settings/app-settings'
import { REASONING_EFFORT_USAGE, REASONING_OPTIONS } from '../../llm/reasoning'
import type { RegisteredBackground } from '../../plugin/registry'
import type { SettingsField } from '../../plugin/types'
import type { BackgroundSelection } from '../../types'
import { GraphicsRow } from './GraphicsRow'
import { FieldRow, readAppValue, Section, writeAppValue } from './SettingsRow'
import { ThemeSelect } from './ThemeSelect'

const GENERAL_FIELDS: SettingsField[] = [
  {
    kind: 'segmented',
    id: 'appearance',
    label: '外观',
    description: '决定界面明暗',
    options: [
      { value: 'light', label: '浅色' },
      { value: 'dark', label: '深色' },
      { value: 'system', label: '跟随系统' },
    ],
    default: 'light',
  },
  {
    kind: 'segmented',
    id: 'reasoning',
    label: '推理强度默认值',
    description: `新会话默认思考深度（合集：${REASONING_EFFORT_USAGE.replace(/\|/g, '/')}）`,
    options: REASONING_OPTIONS.map((item) => ({ value: item.value, label: item.label })),
    default: 'medium',
  },
  {
    kind: 'segmented',
    id: 'toolCardStyle',
    label: '工具卡样式',
    description: '聊天里工具调用的画法：两拍卡（想/调）/ 网页版单行 / 极简单行',
    options: [
      { value: 'beats', label: '两拍卡' },
      { value: 'web', label: '网页版' },
      { value: 'line', label: '单行' },
    ],
    default: 'beats',
  },
]

function BackgroundRows({ images }: { images: RegisteredBackground[] }) {
  const { state, dispatch } = useDesktop()
  const background = state.background
  const currentImage = images.find(
    (item) => item.pluginId === background?.pluginId && item.id === background?.imageId,
  )
  // A stored selection whose plugin is disabled/booted late resolves to
  // nothing. Show the fallback explicitly instead of printing a raw id and
  // leaving the scrim buttons looking active but dead.
  const dangling = background !== null && !currentImage
  const value = currentImage ? `${currentImage.pluginId}:${currentImage.id}` : 'none'

  const selectImage = (next: string) => {
    if (next === 'none') {
      dispatch({ type: 'background', background: null })
      return
    }
    const image = images.find((item) => `${item.pluginId}:${item.id}` === next)
    if (!image) return
    dispatch({
      type: 'background',
      background: selection(image, background?.scrim ?? 'mid', background),
    })
  }

  const setScrim = (scrim: BackgroundSelection['scrim']) => {
    const image = images.find(
      (item) => item.pluginId === background?.pluginId && item.id === background?.imageId,
    )
    if (!image) return
    dispatch({ type: 'background', background: selection(image, scrim, background) })
  }

  return (
    <>
      {dangling ? (
        <div className="settings-row">
          <div className="settings-row-copy">
            <span className="settings-row-label">背景来源不可用</span>
            <span className="settings-row-note">
              当前背景来自已停用或尚未加载的插件，聊天区已回退纯色。
            </span>
          </div>
        </div>
      ) : null}
      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-label">背景</span>
          <span className="settings-row-note">聊天区背景图，默认纯色</span>
        </div>
        <div className="settings-row-control">
          <ThemeSelect
            value={value}
            ariaLabel="背景"
            options={[
              { value: 'none', label: '默认纯色' },
              ...images.map((image) => ({
                value: `${image.pluginId}:${image.id}`,
                label: `${image.pluginName} · ${image.label}`,
              })),
            ]}
            onChange={selectImage}
          />
          <button
            type="button"
            className="btn ghost"
            disabled={background === null}
            onClick={() => dispatch({ type: 'background', background: null })}
          >
            清除
          </button>
        </div>
      </div>
      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-label">背景遮罩</span>
          <span className="settings-row-note">
            更柔和 = 更厚的白遮罩；更清晰 = 壁纸更明显（文字对比度更低）
          </span>
        </div>
        <div className="settings-row-control">
          <div className="segmented" role="group" aria-label="背景遮罩">
            {SCRIMS.map((option) => (
              <button
                key={option.value}
                type="button"
                disabled={currentImage === null}
                className={background?.scrim === option.value ? 'on' : undefined}
                aria-pressed={background?.scrim === option.value}
                onClick={() => setScrim(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </>
  )
}

const SCRIMS: { value: BackgroundSelection['scrim']; label: string }[] = [
  { value: 'weak', label: '更柔和' },
  { value: 'mid', label: '平衡' },
  { value: 'strong', label: '更清晰' },
]

function selection(
  image: RegisteredBackground,
  scrim: BackgroundSelection['scrim'],
  previous?: BackgroundSelection | null,
): BackgroundSelection {
  const same =
    previous?.pluginId === image.pluginId && previous?.imageId === image.id ? previous : null
  // Spread the previous selection so fields added later (position, opacity…)
  // survive a scrim change by construction, not by remembering to list them.
  return {
    ...(same ?? {}),
    pluginId: image.pluginId,
    imageId: image.id,
    scrim,
  }
}

export function GeneralPanel() {
  const { images } = useDesktop()
  const [app, patchApp] = useAppSettings()
  return (
    <Section title="通用">
      {GENERAL_FIELDS.map((field) => (
        <FieldRow
          key={field.id}
          field={field}
          value={readAppValue(app, field.id)}
          onChange={(value) => writeAppValue(patchApp, field.id, value)}
        />
      ))}
      <BackgroundRows images={images} />
      <GraphicsRow />
    </Section>
  )
}

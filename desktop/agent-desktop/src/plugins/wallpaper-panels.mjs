/**
 * Stateful panels for the wallpaper plugin: the gallery overlay and the
 * settings section's inline panel. Kept out of `wallpaper.plugin.mjs` so the
 * wiring file stays small and under the repo's line limit.
 *
 * Data access and side effects arrive as `deps`; this module only renders and
 * reacts to user input.
 */
export function createWallpaperPanels(h, deps) {
  const {
    btn,
    ThemeBar,
    GalleryGrid,
    themes,
    colors,
    readSettings,
    readLocal,
    importFiles,
    apply,
    applyTheme,
    removeLocal,
    clearLocal,
    syncLocal,
    pruneBindings,
    readBindings,
    setImageBinding,
    setGroupBinding,
    setDefaultBinding,
    resetBindings,
    resolveImage,
    defaultThemeId,
    themeLabel,
    labelOf,
    rotationOptions,
    scopeOptions,
    maxLocalImages,
    subscribePanels,
  } = deps
  const { useState, useRef, useEffect } = deps

  function ErrorBox({ error }) {
    if (!error) return null
    return h(
      'div',
      {
        role: 'alert',
        style: {
          marginTop: 10,
          padding: '7px 10px',
          borderRadius: 8,
          background: `var(--surface-muted, #fdecea)`,
          color: `var(--stop, ${colors.danger})`,
          border: `1px solid var(--border, #f5c2bd)`,
          fontSize: 12.5,
          whiteSpace: 'pre-wrap',
        },
      },
      error,
    )
  }

  /** Shared import + remove plumbing for both panels. */
  function useLocalArt(rerender) {
    const [error, setError] = useState(null)
    const [busy, setBusy] = useState(false)
    const fileRef = useRef(null)

    const onFile = async (event) => {
      const files = Array.from(event.target.files ?? [])
      event.target.value = ''
      if (files.length === 0) return
      setBusy(true)
      setError(null)
      try {
        const { added, errors } = await importFiles(files)
        if (errors.length > 0) setError(errors.join('\n'))
        if (added.length > 0) rerender()
      } finally {
        setBusy(false)
      }
    }

    const onRemove = (image) => {
      const result = removeLocal(image.id)
      if (!result.ok) {
        setError(result.reason ?? '移除失败')
        return
      }
      // The image is gone; its theme binding must go with it.
      pruneBindings()
      syncLocal()
      rerender()
    }

    return {
      error,
      setError,
      busy,
      fileRef,
      onFile,
      onRemove,
      input: h('input', {
        ref: fileRef,
        type: 'file',
        multiple: true,
        accept: 'image/png,image/jpeg,image/webp',
        style: { display: 'none' },
        onChange: onFile,
      }),
    }
  }

  function themeBarProps(rerender) {
    const bindings = readBindings()
    const currentImage = currentOfMineImage()
    const info = currentImage ? resolveImage(currentImage) : null
    return {
      themes,
      activeThemeId: info ? info.id : (bindings.default ?? defaultThemeId),
      defaultId: bindings.default ?? defaultThemeId,
      onDefaultThemeChange: (value) => {
        setDefaultBinding(value)
        rerender()
      },
      onApplyTheme: (theme) => {
        applyTheme(theme)
        rerender()
      },
      onResetBindings: () => {
        resetBindings()
        rerender()
      },
    }
  }

  // The factory injects `currentOfMineImage` through `resolveImage`'s caller;
  // see the assignment in `createWallpaperPanels` below.
  const currentOfMineImage = deps.currentOfMineImage

  function galleryGridProps(rerender) {
    const bindings = readBindings()
    const current = currentOfMineImage()
    return {
      themes,
      bindings,
      currentId: current?.imageId ?? null,
      resolveImage,
      defaultLabel: themeLabel(themes, bindings.default ?? defaultThemeId),
      onApply: (image) => {
        apply(image)
        rerender()
      },
      onImageThemeChange: (image, value) => {
        setImageBinding(image, value === '' ? null : value)
        rerender()
      },
      onGroupThemeChange: (group, value) => {
        setGroupBinding(group, value)
        rerender()
      },
    }
  }

  function Gallery({ ctx }) {
    const [, setTick] = useState(0)
    const rerender = () => setTick((n) => n + 1)
    useEffect(() => subscribePanels(rerender), [])
    const settings = readSettings()
    const local = readLocal()
    const art = useLocalArt(rerender)
    const [confirmClear, setConfirmClear] = useState(false)

    const clearAllLocal = () => {
      if (!confirmClear) {
        setConfirmClear(true)
        return
      }
      const result = clearLocal()
      setConfirmClear(false)
      if (!result.ok) {
        art.setError(result.reason ?? '清空失败')
        return
      }
      pruneBindings()
      syncLocal()
      rerender()
    }

    return h(
      'div',
      { style: { width: '100%', minWidth: 0, color: `var(--ink, ${colors.ink})` } },
      h(
        'div',
        { className: 'wp-head' },
        h(
          'div',
          null,
          h('div', { style: { fontSize: 17, fontWeight: 700 } }, '壁纸'),
          h(
            'div',
            { style: { fontSize: 12, color: `var(--muted, ${colors.dim})`, marginTop: 2 } },
            `轮换 ${labelOf(rotationOptions, settings.rotation)} · 范围 ${labelOf(
              scopeOptions,
              settings.scope,
            )} · 最多保留 ${maxLocalImages} 张本地图片`,
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 7, flexWrap: 'wrap', justifyContent: 'flex-end' } },
          btn(art.busy ? '处理中…' : '导入图片', () => art.fileRef.current?.click(), {
            disabled: art.busy,
          }),
          btn('随机', () => {
            deps.randomImageAndApply()
            rerender()
          }),
          btn('下一张', () => {
            deps.nextImageAndApply()
            rerender()
          }),
          btn('清除', () => {
            deps.clearBackground()
            rerender()
          }),
          local.length > 0
            ? btn(confirmClear ? '确认清空？' : '清空我的图片', clearAllLocal)
            : null,
          btn('关闭', () => ctx.close()),
        ),
      ),
      h(ErrorBox, { error: art.error }),
      h(ThemeBar, themeBarProps(rerender)),
      h('div', { style: { marginTop: 14 } }, h(GalleryGrid, galleryGridProps(rerender))),
      art.input,
    )
  }

  function SettingsPreview() {
    const [, setTick] = useState(0)
    const rerender = () => setTick((n) => n + 1)
    useEffect(() => subscribePanels(rerender), [])
    const art = useLocalArt(rerender)

    return h(
      'div',
      { style: { color: `var(--ink, ${colors.ink})` } },
      h(
        'div',
        { style: { display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center' } },
        btn(art.busy ? '处理中…' : '导入图片', () => art.fileRef.current?.click(), {
          disabled: art.busy,
        }),
        btn('随机一张', () => {
          deps.randomImageAndApply()
          rerender()
        }),
        h(
          'span',
          { style: { fontSize: 12, color: `var(--muted, ${colors.dim})` } },
          '点缩略图立即应用；每张图或整个栏目都可以绑定一个“壁纸 + 字体 + UI”主题。',
        ),
      ),
      h(ErrorBox, { error: art.error }),
      h(ThemeBar, themeBarProps(rerender)),
      h(
        'div',
        { style: { marginTop: 12 } },
        h(GalleryGrid, { ...galleryGridProps(rerender), compact: true }),
      ),
      h(
        'p',
        { style: { margin: '10px 0 0', fontSize: 12, color: colors.dim, lineHeight: 1.6 } },
        '本地图片只保存在这台设备，不会上传；以未加密形式存放在浏览器存储中，本机其他插件也能读取。清除应用数据会一并删除。主题绑定只保存主题 id，不包含图片内容。',
      ),
      art.input,
    )
  }

  return { Gallery, SettingsPreview }
}

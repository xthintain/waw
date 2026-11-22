/**
 * `/wallpaper` slash command for the wallpaper plugin.
 *
 * Extracted from the plugin factory so that file stays under the repo's line
 * limit. Every capability it needs (image pools, theme bindings, rotation
 * reset) is injected by the factory.
 */
export function createSlashRunner(deps) {
  const {
    allImages,
    currentOfMine,
    apply,
    randomImage,
    nextImage,
    clear,
    readSettings,
    writeSettings,
    writeRotationState,
    rotationMs,
    rotationOptions,
    poolImages,
    restartRotation,
    resolveImage,
    builtinToneById,
    readThemeBindings,
    setImageBinding,
    themeById,
    themes,
    themeNone,
    defaultThemeId,
    themeLabel,
    labelOf,
  } = deps

  return function runSlash(raw) {
    const args = String(raw ?? '').trim()
    const [command = '', ...rest] = args.split(/\s+/).filter(Boolean)
    const verb = command.toLowerCase()
    if (!verb || verb === 'list') {
      const rows = allImages()
      const current = currentOfMine()
      const lines = rows.map(
        (image) => `${current?.imageId === image.id ? '●' : '○'} ${image.id} — ${image.label}`,
      )
      return [`当前壁纸：${current ? current.imageId : '无'}`, ...lines].join('\n')
    }
    if (verb === 'next') {
      const pick = nextImage()
      if (!pick) return '没有可切换的壁纸'
      apply(pick)
      return `已切换：${pick.label}`
    }
    if (verb === 'random') {
      const pick = randomImage()
      if (!pick) return '没有可切换的壁纸'
      apply(pick)
      return `已切换：${pick.label}`
    }
    if (verb === 'clear') {
      clear()
      return '已清除背景'
    }
    if (verb === 'rotate') {
      const mode = (rest[0] ?? 'toggle').toLowerCase()
      if (mode === 'off') {
        writeSettings({ rotation: 'off' })
        restartRotation()
        return '自动轮换已关闭'
      }
      const preset = mode === 'on' ? '15m' : mode
      if (!rotationOptions.some((option) => option.value === preset)) {
        return `用法：/wallpaper rotate on|off|${rotationOptions.map((o) => o.value).join('|')}`
      }
      writeSettings({ rotation: preset })
      writeRotationState({ lastAppliedAt: Date.now(), intervalMs: rotationMs(preset) })
      if (!currentOfMine()) {
        const pick = randomImage(poolImages(readSettings().scope))
        if (pick) apply(pick)
      }
      restartRotation()
      return `自动轮换：每 ${labelOf(rotationOptions, preset)}`
    }
    if (verb === 'theme') {
      const sub = (rest[0] ?? 'list').toLowerCase()
      const bindings = readThemeBindings()
      if (sub === 'list') {
        const current = currentOfMine()
        const info = current
          ? resolveImage({ id: current.imageId, tone: builtinToneById.get(current.imageId) })
          : null
        const lines = themes.map(
          (theme) => `${info?.theme?.id === theme.id ? '●' : '○'} ${theme.id} — ${theme.label}`,
        )
        return [
          `当前：${info?.theme ? info.theme.label : '无壁纸 / 不使用主题'}（${info?.source ?? '-'}）`,
          `默认：${themeLabel(themes, bindings.default ?? defaultThemeId)}`,
          ...lines,
        ].join('\n')
      }
      const current = currentOfMine()
      if (!current) return '先应用一张壁纸，再用 /wallpaper theme <主题|none|inherit>'
      if (sub === 'inherit' || sub === 'auto') {
        setImageBinding({ id: current.imageId }, null)
        return '这张壁纸已改为跟随栏目/默认主题'
      }
      if (sub === themeNone) {
        setImageBinding({ id: current.imageId }, themeNone)
        return '这张壁纸已关闭主题（保留壁纸）'
      }
      const theme = themeById(sub)
      if (!theme) {
        return `没有这个主题：「${sub}」。可选：${themes.map((item) => item.id).join(' / ')}`
      }
      setImageBinding({ id: current.imageId }, theme.id)
      return `已将当前壁纸绑定到「${theme.label}」`
    }
    const wanted = args.toLowerCase()
    const image = allImages().find(
      (row) => row.id.toLowerCase() === wanted || row.label.toLowerCase() === wanted,
    )
    if (!image) return `没有这张壁纸：「${args}」。用 /wallpaper list 查看目录`
    apply(image)
    return `已切换：${image.label}`
  }
}

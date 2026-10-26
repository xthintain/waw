/**
 * Presentational pieces for the wallpaper plugin.
 *
 * Extracted so the plugin file stays readable. Everything here is pure
 * rendering: colours, theme data and handlers arrive as arguments; no storage
 * or scheduling happens in a render.
 *
 * Important DOM constraint: a card's whole thumbnail is a <button>, so the
 * per-image theme picker is a SIBLING inside `.wp-card-shell`, never a
 * descendant of the button (nested interactive elements are invalid and behave
 * inconsistently). No DOM ids are generated: the gallery is mounted twice at
 * once (the closed overlay stays in the tree while Settings is open), so ids
 * would collide.
 */

export function createWallpaperUi(h, deps) {
  const { colors, builtin, localImages, readLocal, currentOfMine, hintOf } = deps
  const { useState } = deps

  function btn(label, onClick, options = {}) {
    return h(
      'button',
      {
        type: 'button',
        className: 'wp-btn',
        onClick,
        disabled: options.disabled === true,
        title: options.title ?? label,
        style: {
          padding: '7px 12px',
          borderRadius: 8,
          border: `1px solid ${
            options.primary ? `var(--accent, ${colors.accent})` : `var(--border, ${colors.line})`
          }`,
          background: options.primary
            ? `var(--accent, ${colors.accent})`
            : `var(--surface, ${colors.card})`,
          color: options.primary ? '#fff' : 'inherit',
          fontSize: 12.5,
          cursor: options.disabled ? 'not-allowed' : 'pointer',
          opacity: options.disabled ? 0.5 : 1,
        },
      },
      label,
    )
  }

  function themeLabel(themes, id) {
    if (id === 'none') return '不使用主题'
    return themes.find((theme) => theme.id === id)?.label ?? '默认主题'
  }

  /**
   * Theme options grouped by mode, so the light family stays discoverable in
   * every select (the catalogue is large enough that a flat list buries it).
   */
  function themeOptions(themes) {
    return [
      { key: 'light', label: '亮色系' },
      { key: 'dark', label: '深色系' },
    ]
      .map((group) => ({ ...group, rows: themes.filter((theme) => theme.mode === group.key) }))
      .filter((group) => group.rows.length > 0)
      .map((group) =>
        h(
          'optgroup',
          { key: group.key, label: group.label },
          group.rows.map((theme) => h('option', { key: theme.id, value: theme.id }, theme.label)),
        ),
      )
  }

  /**
   * Native <select> dressed by the plugin instead of the OS: removing the
   * platform arrow and drawing our own caret lets the control inherit the
   * settings theme's ink/surface/border. The native widget stays underneath,
   * so keyboard and optgroup behaviour are unchanged.
   */
  function Select({ value, ariaLabel, onChange, children, className }) {
    return h(
      'span',
      { className: className ? `wp-select ${className}` : 'wp-select' },
      h(
        'select',
        {
          value,
          'aria-label': ariaLabel,
          onChange: (event) => onChange(event.currentTarget.value),
        },
        children,
      ),
      h('span', { className: 'wp-select-caret', 'aria-hidden': true }, '▾'),
    )
  }

  /**
   * Theme catalogue strip: shows the full "wallpaper + font + UI" bundle and
   * makes "apply this theme" an explicit action (it also applies the theme's
   * own wallpaper, which is why the button title says so).
   */
  function ThemeBar({
    themes,
    activeThemeId,
    defaultId,
    onDefaultThemeChange,
    onApplyTheme,
    onResetBindings,
  }) {
    const [confirmReset, setConfirmReset] = useState(false)
    const active = themes.find((theme) => theme.id === activeThemeId) ?? null
    return h(
      'div',
      { className: 'wp-theme-bar' },
      h(
        'div',
        { className: 'wp-theme-bar-head' },
        h(
          'div',
          null,
          h('div', { className: 'wp-theme-bar-title' }, '主题'),
          h(
            'div',
            { className: 'wp-theme-bar-sub' },
            `当前：${active ? active.label : '不使用主题'} · 壁纸 + 字体 + UI`,
          ),
        ),
        h(
          'div',
          { className: 'wp-theme-bar-actions' },
          h('span', { className: 'wp-theme-default-label', 'aria-hidden': true }, '默认主题'),
          h(Select, {
            className: 'wp-select-default',
            value: defaultId,
            ariaLabel: '默认主题',
            onChange: onDefaultThemeChange,
            children: [
              themeOptions(themes),
              h('option', { key: 'none', value: 'none' }, '不使用主题'),
            ],
          }),
          btn(confirmReset ? '确认清除？' : '清除绑定', () => {
            if (!confirmReset) {
              setConfirmReset(true)
              return
            }
            setConfirmReset(false)
            onResetBindings()
          }),
        ),
      ),
      [
        { key: 'light', label: '亮色系' },
        { key: 'dark', label: '深色系' },
      ].map((group) => {
        const rows = themes.filter((theme) => theme.mode === group.key)
        if (rows.length === 0) return null
        return h(
          'div',
          { key: group.key, className: 'wp-theme-group' },
          h('div', { className: 'wp-theme-group-label' }, `${group.label} · ${rows.length}`),
          h(
            'div',
            { className: 'wp-theme-cards' },
            rows.map((theme) =>
              h(
                'button',
                {
                  key: theme.id,
                  type: 'button',
                  className: `wp-theme-card${theme.id === activeThemeId ? ' on' : ''}`,
                  title: `套用「${theme.label}」主题（含壁纸）`,
                  'aria-pressed': theme.id === activeThemeId,
                  onClick: () => onApplyTheme(theme),
                },
                h(
                  'span',
                  { className: 'wp-theme-swatches', 'aria-hidden': true },
                  h('i', { style: { background: theme.wallpaper.frameColor } }),
                  h('i', { style: { background: theme.ui.surface } }),
                  h('i', { style: { background: theme.ui.accent } }),
                ),
                h('span', { className: 'wp-theme-name' }, theme.label),
                h('span', { className: 'wp-theme-hint' }, theme.description),
                h(
                  'span',
                  { className: 'wp-theme-fonts', 'aria-hidden': true },
                  h('span', { style: { fontFamily: theme.fonts.sans } }, '正文 Aa'),
                  h('span', { style: { fontFamily: theme.fonts.heading } }, '标题'),
                  h('code', { style: { fontFamily: theme.fonts.mono } }, 'code'),
                ),
              ),
            ),
          ),
        )
      }),
    )
  }

  function WallpaperCard({
    image,
    active,
    local,
    themes,
    themeBound,
    themeInfo,
    onApply,
    onRemove,
    onThemeChange,
  }) {
    const boundTheme = themeInfo?.theme ?? null
    const sourceLabel =
      themeInfo?.source === 'image'
        ? `此图绑定：${boundTheme ? boundTheme.label : '不使用主题'}`
        : themeInfo?.source === 'group'
          ? `继承栏目：${boundTheme ? boundTheme.label : '不使用主题'}`
          : themeInfo?.source === 'default'
            ? `继承默认：${boundTheme ? boundTheme.label : '不使用主题'}`
            : `默认：${boundTheme ? boundTheme.label : '不使用主题'}`
    return h(
      'div',
      { className: 'wp-card-shell', 'data-theme-source': themeInfo?.source ?? 'none' },
      h(
        'button',
        {
          type: 'button',
          className: 'wp-card',
          onClick: () => onApply(image),
          title: `应用「${image.label}」`,
          'aria-pressed': active,
          style: active
            ? { border: `2px solid var(--accent, ${colors.accent})` }
            : { border: `1px solid var(--border, ${colors.line})` },
        },
        h('div', {
          className: 'wp-card-media',
          style: {
            aspectRatio: '16 / 9',
            backgroundImage: `url(${JSON.stringify(image.previewUrl ?? image.url)})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            backgroundColor: `var(--surface-muted, ${colors.soft})`,
          },
        }),
        h(
          'div',
          { className: 'wp-card-meta' },
          h(
            'div',
            { className: 'wp-card-title' },
            themeInfo?.source === 'image'
              ? h('i', {
                  className: 'wp-theme-dot',
                  style: { background: boundTheme?.ui.accent ?? colors.dim },
                  title: sourceLabel,
                })
              : null,
            h('span', { className: 'wp-card-title-text' }, image.label),
          ),
          h(
            'div',
            { className: 'wp-card-hint' },
            `${hintOf(image)} · ${boundTheme ? boundTheme.label : '不使用主题'}`,
          ),
        ),
      ),
      h(
        'div',
        { className: 'wp-card-tools' },
        h('span', { className: 'wp-theme-label', 'aria-hidden': true }, '主题'),
        h(Select, {
          className: 'wp-theme-select',
          value: themeBound,
          ariaLabel: `「${image.label}」的主题，${sourceLabel}`,
          onChange: (value) => onThemeChange(image, value),
          children: [
            h('option', { key: 'inherit', value: '' }, '继承（跟随栏目/默认）'),
            h('option', { key: 'none', value: 'none' }, '不使用主题'),
            themeOptions(themes),
          ],
        }),
      ),
      local
        ? h(
            'button',
            {
              type: 'button',
              className: 'wp-card-remove',
              title: '移除这张本地壁纸',
              'aria-label': `移除 ${image.label}`,
              onClick: (event) => {
                event.stopPropagation()
                onRemove(image)
              },
            },
            '×',
          )
        : null,
    )
  }

  /** Section header with the column-level binding. */
  function GroupHead({ title, count, group, bound, defaultLabel, themes, onChange }) {
    return h(
      'div',
      { className: 'wp-group-head' },
      h('span', { className: 'wp-group-title' }, `${title} · ${count}`),
      h(Select, {
        className: 'wp-group-theme',
        value: bound,
        ariaLabel: `${title}的主题`,
        onChange: (value) => onChange(group, value === '' ? null : value),
        children: [
          h('option', { key: 'inherit', value: '' }, `继承默认（${defaultLabel}）`),
          h('option', { key: 'none', value: 'none' }, '不使用主题'),
          themeOptions(themes),
        ],
      }),
    )
  }

  /**
   * Three columns, mirroring the theme binding targets: 浅色 / 深色 / 我的图片.
   * Empty columns keep their header so a theme can be bound before the first
   * local image exists.
   */
  function GalleryGrid({
    compact = false,
    themes,
    bindings,
    currentId,
    resolveImage,
    defaultLabel,
    onApply,
    onRemove,
    onImageThemeChange,
    onGroupThemeChange,
  }) {
    const local = readLocal()
    const localArt = localImages(local)
    const current = currentOfMine() ?? (currentId ? { imageId: currentId } : null)
    const sections = [
      {
        id: 'light',
        title: '浅色组合',
        images: builtin.filter((image) => image.tone !== 'deep'),
      },
      { id: 'deep', title: '深色组合', images: builtin.filter((image) => image.tone === 'deep') },
      { id: 'local', title: '我的图片', images: localArt },
    ]
    return h(
      'div',
      { className: compact ? 'wp-gallery compact' : 'wp-gallery' },
      sections.map((section) =>
        h(
          'div',
          { key: section.id, className: 'wp-group' },
          h(GroupHead, {
            title: section.title,
            count: section.images.length,
            group: section.id,
            bound: bindings.groups[section.id] ?? '',
            defaultLabel,
            themes,
            onChange: onGroupThemeChange,
          }),
          section.images.length === 0
            ? h('p', { className: 'wp-group-empty' }, '还没有本地图片，导入后自动出现在这里')
            : h(
                'div',
                {
                  className: 'wp-grid',
                  style: {
                    gridTemplateColumns: `repeat(auto-fill, minmax(${compact ? 126 : 146}px, 1fr))`,
                  },
                },
                section.images.map((image) =>
                  h(WallpaperCard, {
                    key: image.id,
                    image,
                    active: current?.imageId === image.id,
                    local: local.some((row) => row.id === image.id),
                    themes,
                    themeBound: bindings.images[image.id] ?? '',
                    themeInfo: resolveImage(image),
                    onApply,
                    onRemove,
                    onThemeChange: onImageThemeChange,
                  }),
                ),
              ),
        ),
      ),
    )
  }

  return { btn, WallpaperCard, GalleryGrid, GroupHead, ThemeBar, themeLabel }
}

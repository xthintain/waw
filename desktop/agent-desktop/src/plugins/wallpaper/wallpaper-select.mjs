/**
 * The wallpaper plugin's own dropdown.
 *
 * The app ships a fancier `ThemeSelect`, but a drop-in plugin cannot import it:
 * that module lives in the app's Vite graph (`src/components/settings`), which
 * does not exist for a file loaded over `/plugin-modules/`. So the plugin draws
 * its own, and the list opens IN FLOW rather than as a fixed popup — the gallery
 * overlay and the settings card both clip overflow, so a portal-style menu would
 * be cut off. Its styles ship with the plugin (`wallpaper-ui-css.mjs`).
 *
 * Only ever constructed inside the factory's browser branch: it touches
 * `document`, which the tui-host evaluation must never do.
 */
export function createThemeSelect(h, hooks) {
  const { useState, useEffect, useRef } = hooks

  return function ThemeSelect({ value, options, ariaLabel, onChange, disabled }) {
    const [open, setOpen] = useState(false)
    const rootRef = useRef(null)
    const label = options.find((option) => option.value === value)?.label ?? (value || '请选择')

    useEffect(() => {
      if (!open) return
      const onDoc = (event) => {
        const root = rootRef.current
        if (root && root.contains(event.target)) return
        setOpen(false)
      }
      const onKey = (event) => {
        if (event.key === 'Escape') setOpen(false)
      }
      document.addEventListener('mousedown', onDoc)
      document.addEventListener('keydown', onKey, true)
      return () => {
        document.removeEventListener('mousedown', onDoc)
        document.removeEventListener('keydown', onKey, true)
      }
    }, [open])

    function choose(next) {
      onChange(next)
      setOpen(false)
    }

    const rows = []
    options.forEach((option, index) => {
      const prev = options[index - 1]
      if (option.group && (!prev || prev.group !== option.group)) {
        rows.push(h('li', { key: `group-${option.group}`, className: 'wp-sel-group' }, option.group))
      }
      rows.push(
        h(
          'li',
          { key: option.value },
          h(
            'button',
            {
              type: 'button',
              role: 'option',
              'aria-selected': option.value === value ? 'true' : 'false',
              className: option.value === value ? 'on' : undefined,
              onClick: () => choose(option.value),
            },
            option.label,
          ),
        ),
      )
    })

    return h(
      'div',
      { className: open ? 'wp-sel open' : 'wp-sel', ref: rootRef },
      h(
        'button',
        {
          type: 'button',
          className: 'wp-sel-trigger',
          'aria-label': ariaLabel,
          'aria-haspopup': 'listbox',
          'aria-expanded': open ? 'true' : 'false',
          disabled: disabled === true,
          onClick: () => {
            if (disabled) return
            setOpen((current) => !current)
          },
        },
        h('span', { className: 'wp-sel-value' }, label),
        h(
          'svg',
          {
            className: 'wp-sel-chev',
            width: 12,
            height: 12,
            viewBox: '0 0 12 12',
            'aria-hidden': true,
          },
          h('path', {
            d: 'M3 4.5l3 3 3-3',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.4,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
          }),
        ),
      ),
      open
        ? h('ul', { className: 'wp-sel-menu', role: 'listbox', 'aria-label': ariaLabel }, rows)
        : null,
    )
  }
}

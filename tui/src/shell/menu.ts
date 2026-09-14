/** Menu bar structure — top-level menus and their submenu items (pure, used by the header + reducer). */

export interface MenuItem {
  label: string
  /** Slash-command name this item triggers, if any. */
  command?: string
}

export interface Menu {
  label: string
  items: MenuItem[]
}

export const menus: Menu[] = [
  {
    label: 'File',
    items: [
      { label: 'New session', command: 'new' },
      { label: 'Resume session', command: 'resume' },
    ],
  },
  {
    label: 'Session',
    items: [
      { label: 'Clear viewport', command: 'clear' },
      { label: 'Resume session', command: 'resume' },
    ],
  },
  {
    label: 'Tools',
    items: [
      { label: 'Tool inventory', command: 'tools' },
      { label: 'Plugins', command: 'plugins' },
      { label: 'Help', command: 'help' },
    ],
  },
  {
    label: 'Agent',
    items: [{ label: 'New session', command: 'new' }],
  },
  {
    label: 'Help',
    items: [{ label: 'Show help', command: 'help' }],
  },
]

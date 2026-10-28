import { describe, expect, it, vi } from 'vitest'
import type { AppConfig } from '../../config/index.js'
import type { PluginHub } from '../../plugin-hub/hub.js'
import { createDesktopToolPorts } from './create.js'

describe('desktop session title port', () => {
  it('notifies the host hook when the model renames the conversation', () => {
    const onTitle = vi.fn()
    const ports = createDesktopToolPorts({
      config: { workspaceRoot: '/tmp', configDir: '/tmp' } as AppConfig,
      plugins: {} as PluginHub,
      shellPolicy: { whitelist: [], blacklist: [] },
      onTitle,
    })

    ports.session.setTitle('排查模型切换')

    expect(onTitle).toHaveBeenCalledWith('排查模型切换')
    expect(ports.session.getTitle()).toBe('排查模型切换')
  })
})

/**
 * A turn's workspace comes from its project — but only when the project is
 * actually known. Treating "not loaded yet" as the default project is how a
 * remote conversation got its binding cleared mid-session.
 */
import { describe, expect, it } from 'vitest'
import { workspaceBindingPlan } from './workspace-binding'

const sessions = [
  { id: 'remote-chat', projectId: 'p-northlab' },
  { id: 'default-chat', projectId: 'default' },
  { id: 'orphan-chat', projectId: 'p-gone' },
]

const projects = [
  { id: 'default', location: '' },
  { id: 'p-northlab', location: 'ssh://northlab/home/xthintain' },
]

describe('workspaceBindingPlan', () => {
  it('binds the project location of the conversation', () => {
    expect(workspaceBindingPlan(sessions, projects, 'remote-chat', 'remote-chat')).toEqual({
      action: 'set',
      location: 'ssh://northlab/home/xthintain',
    })
  })

  it('clears for the default project (no location is a user decision)', () => {
    expect(workspaceBindingPlan(sessions, projects, 'default-chat', 'default-chat')).toEqual({
      action: 'clear',
    })
  })

  it('keeps the host binding when the session is unknown to the sidebar', () => {
    expect(workspaceBindingPlan([], projects, 'remote-chat', 'remote-chat')).toEqual({
      action: 'keep',
      reason: 'unknown-session',
    })
  })

  it('keeps the host binding when the project list has not loaded that project', () => {
    expect(workspaceBindingPlan(sessions, [], 'remote-chat', 'remote-chat')).toEqual({
      action: 'keep',
      reason: 'unknown-project',
    })
  })

  it('resolves through the pre-rebase id when the live id is new', () => {
    // A rebased conversation: the host id is not in the sidebar yet, the client
    // id it replaced still is. Both name the same project.
    expect(workspaceBindingPlan(sessions, projects, 'host-id', 'remote-chat')).toEqual({
      action: 'set',
      location: 'ssh://northlab/home/xthintain',
    })
  })

  it('trims the location and treats whitespace as no location', () => {
    expect(
      workspaceBindingPlan(
        [{ id: 's', projectId: 'p' }],
        [{ id: 'p', location: '  /home/me/ws  ' }],
        's',
        's',
      ),
    ).toEqual({ action: 'set', location: '/home/me/ws' })
    expect(
      workspaceBindingPlan([{ id: 's', projectId: 'p' }], [{ id: 'p', location: '   ' }], 's', 's'),
    ).toEqual({ action: 'clear' })
  })
})

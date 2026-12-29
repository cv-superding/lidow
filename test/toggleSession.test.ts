// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../src/renderer/src/store'
import type { Session } from '@shared/types'

vi.mock('../src/renderer/src/api', () => ({ api: {} }))
const session = (id: string): Session => ({
  id, projectId: 'offline', providerId: 'deepseek', title: '离线样例',
  createdAt: 1, updatedAt: 1, compactedTurns: 0, turns: []
})
beforeEach(() => useStore.setState({
  activeSession: session('current'),
  toggleState: { sessionId: '', think: null, search: null, thinkAvailable: false, searchAvailable: false }
}))

describe('多网页开关状态隔离', () => {
  it('只采信当前会话来源，后台网页和未绑定来源不覆盖', () => {
    const event = { type: 'toggle-state' as const, sessionId: 'current', think: true, search: false, thinkAvailable: true, searchAvailable: true }
    useStore.getState().handleEvent(event)
    const current = useStore.getState().toggleState
    expect(current.think).toBe(true)
    useStore.getState().handleEvent({ ...event, sessionId: 'background', think: false })
    expect(useStore.getState().toggleState).toBe(current)
    useStore.getState().handleEvent({ ...event, sessionId: '', think: false })
    expect(useStore.getState().toggleState).toBe(current)
  })
  it('切换会话后原快照可按来源识别为过期，直到新来源读回', () => {
    useStore.getState().handleEvent({ type: 'toggle-state', sessionId: 'current', think: true, search: true, thinkAvailable: true })
    useStore.setState({ activeSession: session('other') })
    expect(useStore.getState().toggleState.sessionId).not.toBe(useStore.getState().activeSession?.id)
    useStore.getState().handleEvent({ type: 'toggle-state', sessionId: 'other', think: null, search: false, thinkAvailable: true })
    expect(useStore.getState().toggleState).toMatchObject({ sessionId: 'other', think: null, search: false })
  })
})

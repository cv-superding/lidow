// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../src/renderer/src/store'
import type { Session } from '../src/shared/types'

vi.mock('../src/renderer/src/api', () => ({ api: {} }))

const session = (id: string): Session => ({
  id,
  projectId: 'offline',
  providerId: 'deepseek',
  title: '离线样例',
  createdAt: 1,
  updatedAt: 1,
  compactedTurns: 0,
  turns: []
})

beforeEach(() => {
  useStore.setState({ activeSession: session('current'), notices: [] })
})

describe('Web 模式外链提示', () => {
  it('将当前会话的安全外链作为明确的新标签页操作呈现', () => {
    useStore.getState().handleEvent({
      type: 'notice',
      sessionId: 'current',
      level: 'warn',
      message: '外部链接需要在浏览器中打开',
      actionUrl: 'https://docs.example.org/help',
      actionLabel: '在新标签页打开'
    })

    expect(useStore.getState().notices.at(-1)).toMatchObject({
      message: '外部链接需要在浏览器中打开',
      actionUrl: 'https://docs.example.org/help',
      actionLabel: '在新标签页打开'
    })
  })

  it('忽略不属于当前会话的外链操作', () => {
    useStore.getState().handleEvent({
      type: 'notice',
      sessionId: 'background',
      level: 'warn',
      message: '外部链接需要在浏览器中打开',
      actionUrl: 'https://docs.example.org/help',
      actionLabel: '在新标签页打开'
    })

    expect(useStore.getState().notices).toHaveLength(0)
  })
})

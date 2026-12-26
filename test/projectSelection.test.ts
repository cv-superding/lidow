// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LidowApi } from '@shared/ipc'
import type { ProjectInfo } from '@shared/types'
import { ProjectsView } from '@renderer/components/views'
import { useStore } from '@renderer/store'

const api = vi.hoisted(() => ({
  getAppState: vi.fn<LidowApi['getAppState']>(),
  openProject: vi.fn<LidowApi['openProject']>(),
  revealPath: vi.fn<LidowApi['revealPath']>(),
  removeProject: vi.fn<LidowApi['removeProject']>(),
  listProviders: vi.fn<LidowApi['listProviders']>(),
  listSessions: vi.fn<LidowApi['listSessions']>()
}))
vi.mock('@renderer/api', () => ({ api }))

const a: ProjectInfo = { id: 'a', name: '项目 A', root: '/mock/a', createdAt: 1, lastOpenedAt: 1 }
const b: ProjectInfo = { id: 'b', name: '项目 B', root: '/mock/b', createdAt: 2, lastOpenedAt: 2 }
type Snapshot = Awaited<ReturnType<LidowApi['getAppState']>>

function snapshot(projects: ProjectInfo[] = [a, b], activeProjectId = 'a'): Snapshot {
  return {
    projects,
    activeProjectId,
    version: 'test',
    settings: useStore.getState().settings,
    runningSessionIds: []
  }
}

function delayRefresh() {
  let resolve!: (state: Snapshot) => void
  const pending = new Promise<Snapshot>((done) => {
    resolve = done
  })
  api.getAppState.mockReturnValueOnce(pending)
  return (state: Snapshot) => act(async () => resolve(state))
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  api.getAppState.mockResolvedValue(snapshot())
  api.openProject.mockResolvedValue(b)
  api.listProviders.mockResolvedValue([])
  api.listSessions.mockResolvedValue([])
  useStore.setState({ projects: [a, b], activeProjectId: 'a', view: 'projects' })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  useStore.setState(useStore.getInitialState(), true)
  vi.resetAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function render(): Promise<void> {
  await act(async () => root.render(createElement(ProjectsView)))
}

async function click(label: string): Promise<void> {
  // 两个项目中 B 排在最后；弹窗打开时，最后一个「移除」是确认按钮。
  const button = [...container.querySelectorAll('button')].findLast(
    (el) => el.textContent?.trim() === label
  )
  expect(button, `找不到按钮：${label}`).toBeDefined()
  await act(async () => button!.click())
}

function expectActive(project: ProjectInfo): void {
  const current = [...container.querySelectorAll('.card')].find((el) =>
    el.textContent?.includes('当前项目')
  )
  expect(current?.textContent).toContain(project.name)
  expect(useStore.getState().activeProjectId).toBe(project.id)
}

describe('ProjectsView 项目快照', () => {
  it('进页更新目录缺失标记，弹窗刷新会话数，取消不移除项目', async () => {
    const enter = delayRefresh()
    const missing = { ...b, missing: true }
    await render()
    await act(async () => useStore.setState({ sessions: [] }))
    await enter(snapshot([a, missing]))
    expect(container.textContent).toContain('重新选择')
    expect(useStore.getState().projects[1]?.missing).toBe(true)

    api.getAppState.mockResolvedValueOnce(snapshot([a, { ...missing, webChatCount: 3 }]))
    await click('移除')
    expect(container.textContent).toContain('3 个会话')
    await click('取消')
    expect(container.textContent).not.toContain('移除项目')
    expect(container.textContent).toContain(b.name)
    expect(api.removeProject).not.toHaveBeenCalled()
  })

  it.each(['进页', '移除弹窗'])('%s的旧快照晚于切换返回时，仍显示新选中的 B', async (source) => {
    if (source === '移除弹窗') await render()
    const finish = delayRefresh()
    if (source === '进页') await render()
    else {
      await click('移除')
      await click('取消')
    }
    // 列表不变，只有活动项目改变。
    api.getAppState.mockResolvedValueOnce(snapshot(useStore.getState().projects, 'b'))
    await click('切换')
    expectActive(b)
    await finish(snapshot([a, { ...b, missing: true }]))
    expectActive(b)
    expect(container.textContent).not.toContain('目录不存在')
  })

  it('当前项目未变时，进页旧快照也不能恢复全局列表中已移除的 B', async () => {
    const enter = delayRefresh()
    await render()
    await act(async () => useStore.setState({ projects: [a] }))
    await enter(snapshot())
    expect(container.textContent).not.toContain(b.name)
    expect(useStore.getState().projects).toEqual([a])
  })

  it('页面卸载后，未完成的刷新不再改写全局项目', async () => {
    const enter = delayRefresh()
    await render()
    await act(async () => root.render(null))
    await enter(snapshot([{ ...a, missing: true }, b]))
    expect(useStore.getState().projects).toEqual([a, b])
  })

  it('打开目录的失败回调在卸载后才执行时，不再从旧页面刷新列表', async () => {
    let finish!: (ok: boolean) => void
    api.revealPath.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    await render()
    await click('打开目录')
    await act(async () => root.render(null))
    api.getAppState.mockResolvedValueOnce(snapshot([a, { ...b, missing: true }]))
    await act(async () => finish(false))
    expect(useStore.getState().projects).toEqual([a, b])
  })

  it('弹窗已发起新刷新时，先返回的旧进页结果也不能抢先写入', async () => {
    const enter = delayRefresh()
    await render()
    const dialog = delayRefresh()
    await click('移除')
    await enter(snapshot([a, { ...b, webChatCount: 9 }]))
    expect(container.textContent).not.toContain('9 个会话')
    await dialog(snapshot([a, { ...b, webChatCount: 2 }]))
    expect(container.textContent).toContain('2 个会话')
  })

  it.each([false, true])(
    '移除 B 后采用新快照，迟到的弹窗刷新不能恢复 B（B 为缺失的当前项目=%s）',
    async (missing) => {
      const before = snapshot([a, { ...b, missing }], missing ? 'b' : 'a')
      api.getAppState.mockResolvedValueOnce(before)
      await render()
      const dialog = delayRefresh()
      await click('移除')
      api.removeProject.mockResolvedValueOnce({
        removed: true,
        webDeleted: 0,
        webFailed: 0,
        message: '已移除'
      })
      api.getAppState.mockResolvedValueOnce(snapshot([a]))
      await click('移除')
      expect(api.removeProject).toHaveBeenCalledWith('b', false)
      expect(container.textContent).not.toContain(b.name)
      expectActive(a)
      await dialog(before)
      expect(container.textContent).not.toContain(b.name)
      expect(useStore.getState().projects).toEqual([a])
      expectActive(a)
    }
  )
})

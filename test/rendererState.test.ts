import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectInfo, Session, SessionMeta, ToolResult } from '@shared/types'
import type { useStore as storeHook } from '@renderer/store'

const api = vi.hoisted(() => ({
  getSession: vi.fn(),
  listSessions: vi.fn(),
  openProject: vi.fn(),
  getAppState: vi.fn(),
  listProviders: vi.fn()
}))
vi.mock('@renderer/api', () => ({ api }))

function session(text = '回答'): Session {
  return {
    id: 'sess_active', projectId: 'proj_test', providerId: 'deepseek', title: '测试',
    createdAt: 1, updatedAt: 1, compactedTurns: 0,
    turns: [{ id: 'turn_1', role: 'assistant', text, status: 'done', ts: 1 }]
  }
}

const result: ToolResult = {
  callId: 'call_1', name: 'readFile', ok: true, output: 'ok', durationMs: 1
}

let useStore: typeof storeHook
beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  api.getSession.mockReset().mockResolvedValue(session())
  api.listSessions.mockReset().mockResolvedValue([])
  api.openProject.mockReset()
  api.getAppState.mockReset()
  api.listProviders.mockReset().mockResolvedValue([])
  ;({ useStore } = await import('@renderer/store'))
  useStore.setState({ activeSession: session(), streamingText: '', thinkingText: '' })
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('工作台面板导航', () => {
  it('纯净模式请求平台设置后有效主视图应切换到设置页', () => {
    useStore.setState({ pureMode: true, pureView: 'home', view: 'home' })
    useStore.getState().requestSettings('platforms')
    const state = useStore.getState()
    expect(state.settingsSection).toBe('platforms')
    expect(state.pureMode ? state.pureView : state.view).toBe('settings')
  })

  it.each([false, true])('从管理页打开面板会回到工作台（纯净模式=%s）', (pureMode) => {
    useStore.setState({ pureMode, view: 'settings', pureView: 'settings' })
    useStore.getState().openAux('terminal')
    const state = useStore.getState()
    expect(pureMode ? state.pureView : state.view).toBe('home')
    expect(state.auxPanel).toBe('terminal')
  })

  it('切换面板和打开审阅也使用同一个工作台入口', () => {
    useStore.setState({ view: 'files', pureView: 'settings', pureMode: false })
    useStore.getState().toggleAux('files')
    expect(useStore.getState().view).toBe('home')
    useStore.setState({ view: 'settings' })
    useStore.getState().openReview([{ path: 'a.ts', patch: '+a', add: 1, del: 0 }])
    expect(useStore.getState().view).toBe('home')
    expect(useStore.getState().auxPanel).toBe('review')
  })
})

describe('跨项目会话列表', () => {
  it('切换项目后旧登录态通知不能覆盖新平台列表', async () => {
    const projects = ['A', 'B'].map(id => ({ id, root: `F:/${id}`, name: id, createdAt: 1, lastOpenedAt: 1 }))
    useStore.setState({ projects, activeProjectId: 'A' })
    api.listProviders.mockImplementationOnce(() => new Promise(resolve => {
      setTimeout(() => resolve([{ id: 'old' }]), 1000)
    })).mockResolvedValueOnce([{ id: 'new' }])
    useStore.getState().handleEvent({ type: 'providers-changed', projectId: 'A' })
    useStore.setState({ activeProjectId: 'B' })
    await useStore.getState().refreshProviders()
    await vi.advanceTimersByTimeAsync(1000)
    expect(useStore.getState().providers.map(p => p.id)).toEqual(['new'])
  })

  it('切换项目后旧项目的慢列表响应不能覆盖新项目列表', async () => {
    const projects: ProjectInfo[] = [
      { id: 'proj_A', name: 'A', root: 'F:/A', createdAt: 1, lastOpenedAt: 1 },
      { id: 'proj_B', name: 'B', root: 'F:/B', createdAt: 1, lastOpenedAt: 1 }
    ]
    const oldSessions: SessionMeta[] = [
      { id: 'sess_A', projectId: 'proj_A', providerId: 'deepseek', title: 'A', createdAt: 1, updatedAt: 1, compactedTurns: 0 }
    ]
    const newSessions: SessionMeta[] = [
      { id: 'sess_B', projectId: 'proj_B', providerId: 'deepseek', title: 'B', createdAt: 1, updatedAt: 1, compactedTurns: 0 }
    ]
    useStore.setState({ projects, activeProjectId: 'proj_A', activeSession: null })
    api.openProject.mockResolvedValueOnce(projects[1])
    api.getAppState.mockResolvedValueOnce({
      version: 'test', settings: useStore.getState().settings, projects,
      activeProjectId: 'proj_B', runningSessionIds: []
    })
    api.listSessions
      .mockImplementationOnce(() => new Promise<SessionMeta[]>((resolve) => {
        setTimeout(() => resolve(oldSessions), 1000)
      }))
      .mockResolvedValueOnce(newSessions)

    const oldRefresh = useStore.getState().refreshSessions()
    await useStore.getState().openProject(projects[1]!.root)
    expect(useStore.getState().activeProjectId).toBe('proj_B')
    expect(useStore.getState().sessions).toEqual(newSessions)

    await vi.advanceTimersByTimeAsync(1000)
    await oldRefresh
    expect(useStore.getState().activeProjectId).toBe('proj_B')
    expect(useStore.getState().sessions).toEqual(newSessions)
  })
})

describe('流式与落盘同步', () => {
  it('后台会话结束不丢弃活动会话尚未刷新的正文和思考', async () => {
    const state = useStore.getState()
    state.handleEvent({ type: 'turn-chunk', sessionId: 'sess_active', turnId: '', text: '正在回答' })
    state.handleEvent({ type: 'think-chunk', sessionId: 'sess_active', think: '正在思考' })
    state.handleEvent({ type: 'round-done', sessionId: 'sess_background' })
    await vi.advanceTimersByTimeAsync(300)
    expect(useStore.getState().streamingText).toBe('正在回答')
    expect(useStore.getState().thinkingText).toBe('正在思考')
    expect(api.getSession).not.toHaveBeenCalled()
  })

  it('round-done 后立即 loop-state(false) 仍能原子交接流式与落盘正文', async () => {
    useStore.setState({ streamingText: '回答', thinkingText: '思考', runningSessionIds: ['sess_active'] })
    const state = useStore.getState()
    state.handleEvent({ type: 'round-done', sessionId: 'sess_active' })
    state.handleEvent({ type: 'loop-state', sessionId: 'sess_active', running: false })
    await vi.advanceTimersByTimeAsync(150)
    expect(useStore.getState().activeSession?.turns[0]?.text).toBe('回答')
    expect(useStore.getState().streamingText).toBe('')
    expect(useStore.getState().thinkingText).toBe('')
  })

  it('工具结果突发只读取一次会话，并复用未变化的历史轮次', async () => {
    const oldTurn = useStore.getState().activeSession!.turns[0]
    for (let i = 0; i < 20; i++) {
      useStore.getState().handleEvent({ type: 'tool-start', sessionId: 'sess_active', result })
    }
    expect(api.getSession).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(150)
    expect(api.getSession).toHaveBeenCalledTimes(1)
    expect(useStore.getState().activeSession!.turns[0]).toBe(oldTurn)
  })

  it('晚到的旧会话快照不能覆盖较新的快照', async () => {
    let resolveOld!: (value: Session) => void
    let resolveNew!: (value: Session) => void
    api.getSession
      .mockReturnValueOnce(new Promise<Session>((resolve) => { resolveOld = resolve }))
      .mockReturnValueOnce(new Promise<Session>((resolve) => { resolveNew = resolve }))
    useStore.getState().handleEvent({ type: 'session-updated', sessionId: 'sess_active' })
    await vi.advanceTimersByTimeAsync(150)
    useStore.getState().handleEvent({ type: 'session-updated', sessionId: 'sess_active' })
    await vi.advanceTimersByTimeAsync(150)
    resolveNew(session('新快照'))
    await vi.advanceTimersByTimeAsync(0)
    resolveOld(session('旧快照'))
    await vi.advanceTimersByTimeAsync(0)
    expect(useStore.getState().activeSession!.turns[0]!.text).toBe('新快照')
  })

  it('落盘请求未返回时到达的下一轮片段不能被旧收尾清掉', async () => {
    let resolve!: (value: Session) => void
    api.getSession.mockReturnValueOnce(new Promise<Session>((done) => { resolve = done }))
    useStore.setState({ streamingText: '上一轮' })
    useStore.getState().handleEvent({ type: 'round-done', sessionId: 'sess_active' })
    await vi.advanceTimersByTimeAsync(150)
    useStore.getState().handleEvent({ type: 'turn-chunk', sessionId: 'sess_active', turnId: '', text: '下一轮' })
    resolve(session('上一轮'))
    await vi.advanceTimersByTimeAsync(150)
    expect(useStore.getState().streamingText).toBe('下一轮')
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectInfo, Session, SessionMeta, ToolResult } from '@shared/types'
import type { useStore as storeHook } from '@renderer/store'

const api = vi.hoisted(() => ({
  getSession: vi.fn(),
  getActivePlan: vi.fn(),
  createSession: vi.fn(),
  bindSession: vi.fn(),
  sendPrompt: vi.fn(),
  landSession: vi.fn(),
  setPureMode: vi.fn(),
  stop: vi.fn(),
  listSessions: vi.fn(),
  openProject: vi.fn(),
  getAppState: vi.fn(),
  listProviders: vi.fn(),
  listSkills: async () => [], listAgents: async () => [], listRules: async () => [],
  listMemory: async () => [], listMcpServers: async () => [], listMcpTools: async () => [],
  listInstalledPlugins: async () => [], listKnowledgeBases: async () => [],
  listAudit: async () => [], listQuickCommands: async () => [], listTodos: async () => []
}))
vi.mock('@renderer/api', () => ({ api }))
vi.mock('@renderer/webviews', () => ({ webviewWcId: () => 7, webviewUrl: () => '' }))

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
  api.getActivePlan.mockReset().mockResolvedValue(null)
  api.createSession.mockReset()
  api.bindSession.mockReset().mockResolvedValue(undefined)
  api.sendPrompt.mockReset().mockResolvedValue(undefined)
  api.landSession.mockReset().mockResolvedValue(undefined)
  api.stop.mockReset().mockResolvedValue(undefined)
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

const sid = 'sess_active'
const project: ProjectInfo = { id: 'proj_test', name: 'A', root: 'F:/A', createdAt: 1, lastOpenedAt: 1 }

function chunk(text: string, tps = 0): void {
  useStore.getState().handleEvent({ type: 'turn-chunk', sessionId: sid, turnId: 'streaming', text, tps })
}
function think(text: string): void {
  useStore.getState().handleEvent({ type: 'think-chunk', sessionId: sid, think: text })
}
function done(): void {
  useStore.getState().handleEvent({ type: 'round-done', sessionId: sid })
}
function finish(): void {
  useStore.getState().handleEvent({ type: 'loop-state', sessionId: sid, running: false })
}

describe('流式收尾边界', () => {
  it('空心跳不能解除首包等待，也不能覆盖合并窗口里的速度或思考', async () => {
    useStore.setState({ pendingReplySessionId: sid, pendingSince: 1 })
    chunk('')
    think('')
    expect(useStore.getState().pendingReplySessionId).toBe(sid)
    think('推理')
    chunk('答案', 12)
    chunk('')
    think('')
    await vi.advanceTimersByTimeAsync(300)
    expect(useStore.getState()).toMatchObject({
      streamingText: '答案', streamingTps: 12, thinkingText: '推理', pendingReplySessionId: '', pendingSince: 0
    })
  })

  it('收尾后迟到的空心跳不阻止原子交接，且只取一次快照', async () => {
    useStore.setState({ streamingText: '旧正文', thinkingText: '旧思考' })
    api.getSession.mockResolvedValueOnce(session('最终正文'))
    const seen: string[][] = []
    const unsubscribe = useStore.subscribe(s => seen.push([s.activeSession!.turns[0]!.text, s.streamingText, s.thinkingText]))
    useStore.getState().handleEvent({ type: 'session-updated', sessionId: sid })
    done()
    chunk('')
    think('')
    await vi.advanceTimersByTimeAsync(800)
    unsubscribe()
    expect(api.getSession).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([['最终正文', '', '']])
  })

  it('主动停止后，尚未刷新的两条流不能把生成状态写回来', async () => {
    chunk('在途正文', 5)
    think('在途思考')
    await useStore.getState().stop('generate')
    await vi.advanceTimersByTimeAsync(300)
    expect(useStore.getState()).toMatchObject({ streamingText: '', streamingTps: 0, thinkingText: '' })
    expect(api.stop).toHaveBeenCalledWith(sid, 'generate')
  })

  it('失败只发 session-updated 和 loop-state(false) 时不会留下未刷出的正文', async () => {
    chunk('中断前的片段')
    think('中断前的思考')
    useStore.getState().handleEvent({ type: 'session-updated', sessionId: sid })
    finish()
    await vi.advanceTimersByTimeAsync(800)
    expect(api.getSession).toHaveBeenCalledTimes(1)
    expect(useStore.getState()).toMatchObject({ streamingText: '', thinkingText: '' })
  })

  it('上一轮 800ms 兜底不能清除同文新轮或尚未刷出的新思考', async () => {
    useStore.setState({ streamingText: '一样' })
    finish()
    chunk('一样', 5)
    think('下一轮')
    await vi.advanceTimersByTimeAsync(800)
    expect(useStore.getState()).toMatchObject({ streamingText: '一样', streamingTps: 5, thinkingText: '下一轮' })
  })

  it('收尾快照慢于 800ms 也不能先清屏再显示落盘正文', async () => {
    useStore.setState({ streamingText: '待交接' })
    api.getSession.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(session('已交接')), 800)))
    done()
    finish()
    await vi.advanceTimersByTimeAsync(800)
    expect(useStore.getState().streamingText).toBe('待交接')
    await vi.advanceTimersByTimeAsync(150)
    expect(useStore.getState().streamingText).toBe('')
    expect(useStore.getState().activeSession?.turns[0]?.text).toBe('已交接')
  })

  it.each(['正文', '思考'])('下一轮只到同文%s时，仍要交接另一条旧流', async (kind) => {
    useStore.setState({ streamingText: '内容', thinkingText: '推理' })
    done()
    if (kind === '正文') chunk('内容')
    else think('推理')
    await vi.advanceTimersByTimeAsync(300)
    expect(useStore.getState()).toMatchObject({
      streamingText: kind === '正文' ? '内容' : '', thinkingText: kind === '思考' ? '推理' : ''
    })
  })

  it.each(['空值', '拒绝'])('收尾读取返回%s也能退出等待，普通刷新失败不清流', async (kind) => {
    useStore.setState({ streamingText: '内容', pendingReplySessionId: sid, pendingSince: 1 })
    if (kind === '空值') api.getSession.mockResolvedValue(null)
    else api.getSession.mockRejectedValue(new Error('读取失败'))
    useStore.getState().handleEvent({ type: 'session-updated', sessionId: sid })
    await vi.advanceTimersByTimeAsync(150)
    expect(useStore.getState().streamingText).toBe('内容')
    done()
    await vi.advanceTimersByTimeAsync(150)
    expect(useStore.getState()).toMatchObject({ streamingText: '', pendingReplySessionId: '', pendingSince: 0 })
  })
})

describe('相同会话快照', () => {
  it.each([true, false])('相同的会话、列表、标题及循环状态不唤醒订阅者（空历史=%s）', async (empty) => {
    const prev = session()
    if (empty) prev.turns = []
    const { turns, ...meta } = prev
    useStore.setState({ activeSession: prev, activeProjectId: project.id, projects: [project], sessions: [meta] })
    api.getSession.mockResolvedValue(structuredClone(prev))
    api.listSessions.mockResolvedValue([structuredClone(meta)])
    const notify = vi.fn()
    const unsubscribe = useStore.subscribe(notify)
    const { handleEvent } = useStore.getState()
    handleEvent({ type: 'session-title', sessionId: sid, title: meta.title })
    handleEvent({ type: 'session-updated', sessionId: sid })
    finish()
    await vi.advanceTimersByTimeAsync(800)
    unsubscribe()
    expect(notify).not.toHaveBeenCalled()
    expect(useStore.getState().activeSession).toBe(prev)
    expect(api.listSessions).toHaveBeenCalledTimes(1)
    api.getSession.mockResolvedValueOnce({ ...structuredClone(prev), titleLocked: true })
    handleEvent({ type: 'session-updated', sessionId: sid })
    await vi.advanceTimersByTimeAsync(150)
    expect(useStore.getState().activeSession?.titleLocked).toBe(true)
    expect(useStore.getState().activeSession?.turns).toBe(turns)
  })
})

const other = { ...session('乙'), id: 'sess_B' }
const tab = {
  id: 'tab_test', providerId: 'deepseek', providerName: '测试', accountId: '', partition: '',
  overlayPath: '', home: '', sessionId: sid, wcId: 7, connected: true, loggedIn: false
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

describe('会话选择与在途请求', () => {
  beforeEach(() => {
    useStore.setState({ projects: [project], activeProjectId: project.id, tabs: [tab], activeTabId: tab.id })
  })

  it('A 的刷新排队时切到 B，B 的收尾不能被旧计时器吞掉或重复读取', async () => {
    const { handleEvent, openSession } = useStore.getState()
    handleEvent({ type: 'session-updated', sessionId: sid })
    api.getSession.mockResolvedValueOnce(other).mockResolvedValueOnce({ ...session('乙完成'), id: other.id })
    await openSession(other.id)
    useStore.setState({ streamingText: '乙生成中' })
    handleEvent({ type: 'session-updated', sessionId: other.id })
    handleEvent({ type: 'round-done', sessionId: other.id })
    await vi.advanceTimersByTimeAsync(150)
    expect(api.getSession.mock.calls).toEqual([[other.id], [other.id]])
    expect(useStore.getState().activeSession?.turns[0]?.text).toBe('乙完成')
    expect(useStore.getState().streamingText).toBe('')
  })

  it('A → B → A 不复活 A 上次离开前未刷出的片段', async () => {
    chunk('旧回答')
    think('旧思考')
    api.getSession.mockResolvedValueOnce(other)
    await useStore.getState().openSession(other.id)
    await useStore.getState().openSession(sid)
    await vi.advanceTimersByTimeAsync(300)
    expect(useStore.getState()).toMatchObject({ streamingText: '', thinkingText: '' })
  })

  it('A → B → A 后，旧兜底不能清理新等待，未发起的旧快照也不再读取', async () => {
    useStore.setState({ pendingReplySessionId: sid, pendingSince: 1 })
    useStore.getState().handleEvent({ type: 'session-updated', sessionId: sid })
    finish()
    api.getSession.mockResolvedValueOnce(other)
    await useStore.getState().openSession(other.id)
    await useStore.getState().openSession(sid)
    useStore.setState({ pendingReplySessionId: sid, pendingSince: 2 })
    await vi.advanceTimersByTimeAsync(800)
    expect(useStore.getState().pendingReplySessionId).toBe(sid)
    expect(api.getSession).toHaveBeenCalledTimes(2)
  })

  it('重新点当前标签不会使已发出的收尾快照失效', async () => {
    const read = deferred<Session>()
    api.getSession.mockReturnValueOnce(read.promise)
    useStore.setState({ streamingText: '回答中' })
    done()
    await vi.advanceTimersByTimeAsync(150)
    useStore.getState().setActiveTab(tab.id)
    read.resolve(session('完成'))
    await vi.advanceTimersByTimeAsync(0)
    expect(useStore.getState().streamingText).toBe('')
    expect(useStore.getState().activeSession?.turns[0]?.text).toBe('完成')
    expect(api.getSession).toHaveBeenCalledTimes(1)
  })

  it('纯净模式的旧读取不能回滚同一会话已交接的最终快照', async () => {
    const read = deferred<Session>()
    api.getSession.mockReturnValueOnce(read.promise).mockResolvedValueOnce(session('完成'))
    useStore.getState().setPure(true)
    done()
    await vi.advanceTimersByTimeAsync(150)
    read.resolve(session('旧快照'))
    await vi.advanceTimersByTimeAsync(0)
    expect(useStore.getState().activeSession?.turns[0]?.text).toBe('完成')
  })

  it('标题事件晚于快照请求时，保留新标题和快照里的新轮次', async () => {
    const read = deferred<Session>()
    const list = deferred<SessionMeta[]>()
    api.getSession.mockReturnValueOnce(read.promise)
    api.listSessions.mockReturnValueOnce(list.promise)
    useStore.setState({ sessions: [session()] })
    done()
    await vi.advanceTimersByTimeAsync(150)
    useStore.getState().handleEvent({ type: 'session-title', sessionId: sid, title: '新标题' })
    read.resolve(session('完成'))
    list.resolve([session(), other])
    await vi.advanceTimersByTimeAsync(0)
    expect(useStore.getState().activeSession?.title).toBe('新标题')
    expect(useStore.getState().activeSession?.turns[0]?.text).toBe('完成')
    expect(useStore.getState().sessions.map(m => m.title)).toEqual(['新标题', '测试'])
  })

  it('后台续接不读取整份会话，也不在用户稍后打开源会话时抢占', async () => {
    const read = deferred<Session>()
    api.getSession.mockImplementation((id: string) => id === 'continued' ? read.promise : Promise.resolve(other))
    useStore.getState().handleEvent({ type: 'session-switched', fromSessionId: other.id, sessionId: 'continued' })
    await useStore.getState().openSession(other.id)
    read.resolve({ ...other, id: 'continued' })
    await vi.advanceTimersByTimeAsync(0)
    expect(useStore.getState().activeSession?.id).toBe(other.id)
    expect(api.getSession.mock.calls).toEqual([[other.id]])
  })

  it('续接清除旧流，保留迁移的等待，新会话首包能解除等待', async () => {
    useStore.setState({ streamingText: '旧正文', thinkingText: '旧思考', pendingReplySessionId: sid, pendingSince: 1 })
    api.getSession.mockResolvedValueOnce(other)
    useStore.getState().handleEvent({ type: 'session-switched', fromSessionId: sid, sessionId: other.id })
    await vi.advanceTimersByTimeAsync(0)
    expect(useStore.getState()).toMatchObject({
      activeSession: { id: other.id }, streamingText: '', thinkingText: '', pendingReplySessionId: other.id
    })
    useStore.getState().handleEvent({ type: 'think-chunk', sessionId: other.id, think: '新思考' })
    expect(useStore.getState().pendingReplySessionId).toBe('')
  })

  it('删除正在加载的标签会话不能让旧请求复活它', async () => {
    const read = deferred<Session>()
    api.getSession.mockReturnValueOnce(read.promise)
    useStore.setState({ tabs: [{ ...tab, sessionId: other.id }] })
    useStore.getState().setActiveTab(tab.id)
    useStore.getState().handleEvent({ type: 'session-deleted', sessionId: other.id, title: other.title })
    read.resolve(other)
    await vi.advanceTimersByTimeAsync(0)
    expect(useStore.getState().activeSession).toBeNull()
  })

  it('初始化建议的旧读取不能抢回同一标签上后来打开的会话', async () => {
    const read = deferred<Session>()
    api.getSession.mockReturnValueOnce(read.promise).mockResolvedValueOnce(other)
    useStore.getState().handleEvent({ type: 'ui-pure-suggestion', sessionId: sid, webContentsId: 7 })
    await useStore.getState().openSession(other.id)
    read.resolve(session())
    await vi.advanceTimersByTimeAsync(0)
    expect(useStore.getState().activeSession?.id).toBe(other.id)
  })
})

describe('项目切换与发送边界', () => {
  const b = { ...project, id: 'proj_B', root: 'F:/B' }
  const projects = [project, b]
  const stateB = { projects, activeProjectId: b.id }
  const stateA = { projects, activeProjectId: project.id }
  beforeEach(() => {
    useStore.setState({ projects, activeProjectId: project.id, tabs: [tab], activeTabId: tab.id })
  })

  it('项目广播切换时同时清空旧会话、片段和等待，不再二次读取项目快照', async () => {
    api.getAppState.mockResolvedValue(stateB)
    useStore.setState({ streamingText: '旧正文', thinkingText: '旧思考', streamingTps: 12, pendingReplySessionId: sid, pendingSince: 1 })
    useStore.getState().handleEvent({ type: 'projects-changed', sessionId: '' })
    await vi.advanceTimersByTimeAsync(0)
    expect(useStore.getState()).toMatchObject({
      activeProjectId: b.id, activeSession: null, streamingText: '', thinkingText: '', streamingTps: 0,
      pendingReplySessionId: '', pendingSince: 0, tabs: [{ sessionId: '' }]
    })
    expect(api.getAppState).toHaveBeenCalledTimes(1)
    expect(api.listSessions.mock.calls).toEqual([[b.id]])
  })

  it.each(['广播', '手动', '全刷新'])('旧项目的%s结果不能覆盖已完成的项目切换', async (source) => {
    const read = deferred<typeof stateA>()
    api.getAppState.mockReturnValueOnce(read.promise).mockResolvedValue(stateB)
    const { handleEvent, openProject, refreshAll } = useStore.getState()
    if (source === '广播') handleEvent({ type: 'projects-changed', sessionId: '' })
    else if (source === '手动') void openProject(project.root)
    else void refreshAll()
    await vi.advanceTimersByTimeAsync(0)
    await openProject(b.root)
    useStore.setState({ activeSession: { ...other, projectId: b.id }, streamingText: '新项目' })
    read.resolve(stateA)
    await vi.advanceTimersByTimeAsync(0)
    expect(useStore.getState()).toMatchObject({
      activeProjectId: b.id, activeSession: { id: other.id }, streamingText: '新项目'
    })
    expect(api.getAppState).toHaveBeenCalledTimes(2)
  })

  it('打开项目与自身广播共享项目和列表读取，等待切换完成后再返回', async () => {
    api.openProject.mockImplementationOnce(async () => {
      useStore.getState().handleEvent({ type: 'projects-changed', sessionId: '' })
      return b
    })
    api.getAppState.mockResolvedValue(stateB)
    await useStore.getState().openProject(b.root)
    expect(useStore.getState().activeProjectId).toBe(b.id)
    expect(api.getAppState).toHaveBeenCalledTimes(1)
    expect(api.listSessions.mock.calls).toEqual([[b.id]])
  })

  it('新项目已生效时，旧网页激活事件不能混入上个项目的会话', async () => {
    api.getAppState.mockResolvedValue(stateB)
    await useStore.getState().openProject(b.root)
    useStore.getState().handleEvent({
      type: 'web-session-activated', sessionId: sid, providerId: tab.providerId, projectId: project.id
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(useStore.getState().activeSession).toBeNull()
    expect(useStore.getState().tabs[0]?.sessionId).toBe('')
  })

  it('单会话停止在无选中会话时不能变成全局停止', async () => {
    useStore.setState({ activeSession: null, runningSessionIds: [other.id] })
    await useStore.getState().stop('all')
    expect(api.stop).not.toHaveBeenCalled()
    useStore.setState({ activeSession: session() })
    await useStore.getState().stop('all')
    expect(api.stop.mock.calls).toEqual([[sid, 'all']])
  })

  it('明确的全部停止只发一次全局请求，丢弃网页直发尚未刷出的片段', async () => {
    useStore.setState({ streamingText: '已显示', streamingTps: 8, thinkingText: '旧思考', runningSessionIds: [other.id] })
    chunk('新片段', 9)
    think('在途思考')
    await useStore.getState().stopAll()
    await vi.advanceTimersByTimeAsync(800)
    expect(api.stop.mock.calls).toEqual([['', 'all']])
    expect(useStore.getState()).toMatchObject({ streamingText: '', streamingTps: 0, thinkingText: '' })
  })

  it('只有后台任务也能明确全部停止，失败时提示且不重复发送', async () => {
    useStore.setState({ activeSession: null, runningSessionIds: [other.id] })
    api.stop.mockRejectedValueOnce(new Error('模拟失败'))
    await useStore.getState().stopAll()
    expect(api.stop.mock.calls).toEqual([['', 'all']])
    expect(useStore.getState().notices.at(-1)).toMatchObject({ level: 'warn', message: expect.stringContaining('模拟失败') })
  })

  it.each(['快照', '兜底'])('新发送的等待不能被上轮%s清除', async (source) => {
    useStore.setState({ streamingText: '上一轮' })
    if (source === '快照') done()
    else finish()
    await useStore.getState().sendPrompt('新任务')
    await vi.advanceTimersByTimeAsync(800)
    expect(api.sendPrompt).toHaveBeenCalledTimes(1)
    expect(useStore.getState().pendingReplySessionId).toBe(sid)
  })

  it('旧发送失败不能清除切换后新发送的等待', async () => {
    const send = deferred<void>()
    api.sendPrompt.mockReturnValueOnce(send.promise)
    const first = useStore.getState().sendPrompt('旧任务')
    await vi.advanceTimersByTimeAsync(0)
    api.getSession.mockResolvedValueOnce(other)
    await useStore.getState().openSession(other.id)
    await useStore.getState().sendPrompt('新任务')
    send.reject(new Error('发送失败'))
    await expect(first).rejects.toThrow('发送失败')
    expect(useStore.getState().pendingReplySessionId).toBe(other.id)
  })

  it('等待绑定期间切走，不再发旧任务或挂上旧等待', async () => {
    const binding = deferred<void>()
    api.bindSession.mockReturnValueOnce(binding.promise)
    const first = useStore.getState().sendPrompt('旧任务')
    api.getSession.mockResolvedValueOnce(other)
    await useStore.getState().openSession(other.id)
    binding.resolve()
    await expect(first).rejects.toThrow()
    expect(api.sendPrompt).not.toHaveBeenCalled()
    expect(useStore.getState().pendingReplySessionId).toBe('')
  })

  it('在发送前的定位期间点击停止，原任务不能继续发出', async () => {
    const land = deferred<void>()
    api.landSession.mockReturnValueOnce(land.promise)
    useStore.setState({ activeSession: { ...session(), providerUrl: 'synthetic' } })
    const first = useStore.getState().sendPrompt('停止的任务')
    await vi.advanceTimersByTimeAsync(0)
    await useStore.getState().stop('generate')
    land.resolve()
    await expect(first).rejects.toThrow()
    expect(api.sendPrompt).not.toHaveBeenCalled()
    expect(useStore.getState().pendingSince).toBe(0)
  })

  it('新建后的列表慢响应不能向调用方返回已经切走的会话', async () => {
    const list = deferred<SessionMeta[]>()
    api.listSessions.mockReturnValueOnce(list.promise)
    api.createSession.mockResolvedValueOnce(other)
    const created = useStore.getState().createSession(tab.providerId)
    await vi.advanceTimersByTimeAsync(0)
    await useStore.getState().openSession(sid)
    list.resolve([])
    expect(await created).toBeNull()
    expect(useStore.getState().activeSession?.id).toBe(sid)
  })
})

describe('流式与落盘同步', () => {
  it('流式快照只在值变化时通知工作台，保留首包解除等待和速度更新', async () => {
    const sessionId = 'sess_active'
    useStore.setState({ pendingReplySessionId: sessionId })
    const notify = vi.fn()
    const unsubscribe = useStore.subscribe(notify)
    const send = (tps: number): void => {
      const state = useStore.getState()
      state.handleEvent({ type: 'turn-chunk', sessionId, turnId: '', text: '已有内容', tps })
      state.handleEvent({ type: 'think-chunk', sessionId, think: '同一份思考' })
    }
    try {
      send(10)
      expect(useStore.getState().pendingReplySessionId).toBe('')
      await vi.advanceTimersByTimeAsync(300)
      expect(useStore.getState().streamingText).toBe('已有内容')
      notify.mockClear()
      for (let i = 0; i < 10; i++) send(10)
      await vi.advanceTimersByTimeAsync(300)
      expect(notify.mock.calls.length).toBe(0)
      send(12)
      await vi.advanceTimersByTimeAsync(300)
      expect(useStore.getState().streamingTps).toBe(12)
      expect(notify.mock.calls.length).toBe(1)
    } finally {
      unsubscribe()
    }
  })

  it('合并窗口里的空心跳不能覆盖还未刷新的新正文', async () => {
    const send = (text: string): void => useStore.getState().handleEvent({
      type: 'turn-chunk', sessionId: 'sess_active', turnId: '', text, tps: 0
    })
    useStore.setState({ streamingText: '上次' })
    send('新正文')
    send('')
    await vi.advanceTimersByTimeAsync(150)
    expect(useStore.getState().streamingText).toBe('新正文')
    send('修订版')
    await vi.advanceTimersByTimeAsync(150)
    expect(useStore.getState().streamingText).toBe('修订版')
  })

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

  it('会话刷新不能因长度相同而漏掉附件、工具输出和展示内容的更正', async () => {
    const prev = session()
    prev.turns[0]!.attachments = [{ name: '旧图', preview: 'abc' }]
    prev.turns.push(
      { ...prev.turns[0]!, id: 'turn_2', toolResults: [result] },
      { ...prev.turns[0]!, id: 'turn_3', toolResults: [{ ...result, display: { kind: 'text', text: '旧' } }] }
    )
    const next = structuredClone(prev)
    next.turns[0]!.attachments![0]!.preview = 'xyz'
    next.turns[1]!.toolResults![0]!.output = 'no'
    next.turns[2]!.toolResults![0]!.display = { kind: 'text', text: '新' }
    useStore.setState({ activeSession: prev })
    api.getSession.mockResolvedValueOnce(next)
    useStore.getState().handleEvent({ type: 'session-updated', sessionId: prev.id })
    await vi.advanceTimersByTimeAsync(150)
    expect(useStore.getState().activeSession?.turns).toEqual(next.turns)
  })

  it('轮次重排后沿用新顺序和原有未改变的行对象', async () => {
    const prev = session()
    const first = prev.turns[0]!
    const second = { ...first, id: 'turn_2', text: '第二条' }
    prev.turns.push(second)
    useStore.setState({ activeSession: prev })
    api.getSession.mockResolvedValueOnce({ ...prev, turns: structuredClone([second, first]) })
    useStore.getState().handleEvent({ type: 'session-updated', sessionId: prev.id })
    await vi.advanceTimersByTimeAsync(150)
    const turns = useStore.getState().activeSession!.turns
    expect(turns[0]).toBe(second)
    expect(turns[1]).toBe(first)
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

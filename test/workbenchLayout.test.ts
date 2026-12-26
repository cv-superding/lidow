// @vitest-environment jsdom
import { act, createElement, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '../src/renderer/src/components/AppShell'
import { PureModeShell } from '../src/renderer/src/components/PureModeShell'
import { useStore, type ViewId } from '../src/renderer/src/store'

const webview = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }))

vi.mock('../src/renderer/src/components/WebTabs', () => ({
  WebTabs: () => {
    useEffect(() => {
      webview.mounts++
      return () => {
        webview.unmounts++
      }
    }, [])
    return createElement('div', { 'data-testid': 'web-tabs' }, '平台网页')
  }
}))
vi.mock('../src/renderer/src/components/ChatPanel', () => ({
  ChatPanel: () => createElement('div', { 'data-testid': 'native-chat' }, '原生对话')
}))
vi.mock('../src/renderer/src/components/RightDock', () => ({ RightDock: () => null }))
vi.mock('../src/renderer/src/components/WhalePet', () => ({ WhalePet: () => null }))
vi.mock('../src/renderer/src/components/HelpPanel', () => ({ HelpPanel: () => null }))
vi.mock('../src/renderer/src/components/UpdatePrompt', () => ({ UpdatePrompt: () => null }))
vi.mock('../src/renderer/src/components/SkillsView', () => ({ SkillsView: () => null }))
vi.mock('../src/renderer/src/components/TitleBar', () => ({
  WindowControls: () => null,
  PureMenuBar: () => null
}))
vi.mock('../src/renderer/src/components/views', () => ({
  SessionsView: () => null,
  FilesView: () => null,
  TasksView: () => null,
  PluginsView: () => null,
  MemoryView: () => null,
  KnowledgeView: () => null,
  AuditView: () => null,
  SettingsView: () => null,
  AgentsView: () => null,
  McpView: () => null,
  QuickCommandsView: () => null,
  ProjectsView: () => null
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Element.prototype.scrollIntoView = vi.fn()
  webview.mounts = 0
  webview.unmounts = 0
  useStore.setState(
    {
      ...useStore.getInitialState(),
      booted: true,
      boot: vi.fn().mockResolvedValue(undefined),
      projects: [
        { id: 'workspace', name: '示例项目', root: '/workspace', createdAt: 1, lastOpenedAt: 1 }
      ],
      activeProjectId: 'workspace'
    },
    true
  )
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function renderShell(): Promise<void> {
  await act(async () => root.render(createElement(AppShell)))
}

async function click(button: Element | null): Promise<void> {
  expect(button, '应存在可操作的导航按钮').not.toBeNull()
  await act(async () => button!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
}

type SidebarProps = NonNullable<Parameters<typeof PureModeShell>[0]>

describe('共享侧栏的 Web 功能边界', () => {
  it.each([false, true])('仅桌面显示可用的命令面板入口（web=%s）', async (web) => {
    await act(async () => root.render(createElement<SidebarProps>(PureModeShell, { web })))
    const command = container.querySelector('button[aria-label="命令面板"]')
    if (web) expect(command).toBeNull()
    else expect(command).not.toBeNull()
  })

  it.each([false, true])('仅桌面项目菜单提供管理工作区入口（web=%s）', async (web) => {
    await act(async () => root.render(createElement<SidebarProps>(PureModeShell, { web })))
    await click(container.querySelector('button[aria-label="切换项目"]'))
    const manage = container.querySelector('[data-workspace-view="projects"]')
    if (web) expect(manage).toBeNull()
    else {
      await click(manage)
      expect(useStore.getState().view).toBe('projects')
    }
  })

  it('Web 仍可登录和切换已有项目', async () => {
    const onLogin = vi.fn()
    const openProject = vi.fn(async () => {
      useStore.setState({ activeProjectId: 'second' })
    })
    useStore.setState({
      projects: [
        ...useStore.getState().projects,
        { id: 'second', name: '另一个项目', root: '/second', createdAt: 2, lastOpenedAt: 2 }
      ],
      openProject
    })
    await act(async () =>
      root.render(createElement<SidebarProps>(PureModeShell, { web: true, onLogin }))
    )
    await click(
      [...container.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('登录平台')
      ) ?? null
    )
    expect(onLogin).toHaveBeenCalledOnce()
    await click(container.querySelector('button[aria-label="切换项目"]'))
    await click(
      [...container.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('另一个项目')
      ) ?? null
    )
    expect(openProject).toHaveBeenCalledWith('/second')
    expect(container.querySelector('button[aria-label="切换项目"]')?.textContent).toContain(
      '另一个项目'
    )
    expect(container.querySelector('.workspace-project-menu')).toBeNull()
  })

  it('桌面命令按钮仍打开已挂载的命令面板', async () => {
    await renderShell()
    await click(container.querySelector('button[aria-label="命令面板"]'))
    expect(container.querySelector('[role="dialog"][aria-label="命令面板"]')).not.toBeNull()
  })
})

describe('工作台顶栏「全部停止」', () => {
  const invoke = vi.fn()
  const current = {
    id: 'current',
    projectId: 'workspace',
    title: '当前会话',
    providerId: 'test',
    createdAt: 1,
    updatedAt: 1,
    compactedTurns: 0,
    turns: []
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('lidow', { invoke: invoke.mockReset().mockResolvedValue(undefined) })
    useStore.setState({ activeSession: current })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function stopButton(): HTMLButtonElement | null {
    return (
      [...container.querySelectorAll<HTMLButtonElement>('header button')].find(
        (button) => button.textContent?.trim() === '全部停止'
      ) ?? null
    )
  }

  it.each([current, null])('仅后台运行时不受当前选择限制（选中=%o）', async (activeSession) => {
    useStore.setState({ activeSession, runningSessionIds: ['background'] })
    await renderShell()
    await click(stopButton())
    expect(invoke.mock.calls).toEqual([['stop', ['', 'all']]])
  })

  it('当前和后台都在运行时只发一次全局停止，并立即解除当前首包等待', async () => {
    useStore.setState({
      runningSessionIds: ['current', 'background'],
      pendingReplySessionId: 'current',
      pendingSince: 1
    })
    await renderShell()
    await click(stopButton())
    expect(invoke.mock.calls).toEqual([['stop', ['', 'all']]])
    expect(useStore.getState()).toMatchObject({ pendingReplySessionId: '', pendingSince: 0 })
  })

  it('只有网页流、没有运行循环时也退出生成状态，合并窗口里的旧片段不能恢复按钮', async () => {
    useStore.setState({ streamingText: '正文', streamingTps: 9, thinkingText: '思考' })
    const { handleEvent } = useStore.getState()
    handleEvent({ type: 'turn-chunk', sessionId: 'current', turnId: 'reply', text: '未刷新正文' })
    handleEvent({ type: 'think-chunk', sessionId: 'current', think: '未刷新思考' })
    await renderShell()
    await click(stopButton())
    expect(invoke.mock.calls).toEqual([['stop', ['', 'all']]])
    expect(stopButton()).toBeNull()
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    expect(useStore.getState()).toMatchObject({
      streamingText: '',
      streamingTps: 0,
      thinkingText: ''
    })
    expect(stopButton()).toBeNull()
  })

  it('全局停止失败时显示原因，后台任务仍可重试停止', async () => {
    useStore.setState({ runningSessionIds: ['background'] })
    invoke.mockRejectedValueOnce(new Error('模拟 IPC 中断'))
    await renderShell()
    await click(stopButton())
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toContain('模拟 IPC 中断')
    expect(stopButton()).not.toBeNull()
    expect(invoke.mock.calls).toEqual([['stop', ['', 'all']]])
  })
})

describe('统一桌面工作台', () => {
  it('网页、纯净和管理视图使用同一个侧栏，平台网页只挂载一次', async () => {
    await renderShell()
    const sidebar = container.querySelector('aside[aria-label="项目与会话"]')
    const tabs = container.querySelector('[data-testid="web-tabs"]')
    expect(sidebar).not.toBeNull()
    expect(sidebar?.textContent).toContain('示例项目')
    expect(tabs).not.toBeNull()

    await act(async () => useStore.setState({ pureMode: true, pureView: 'home' }))
    expect(container.querySelector('aside[aria-label="项目与会话"]')).toBe(sidebar)
    expect(container.querySelector('[data-testid="native-chat"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="web-tabs"]')).toBe(tabs)
    expect(tabs?.parentElement?.style.visibility).toBe('hidden')

    await act(async () => useStore.setState({ pureView: 'settings' }))
    expect(container.querySelector('aside[aria-label="项目与会话"]')).toBe(sidebar)
    expect(container.querySelector('[data-testid="web-tabs"]')).toBe(tabs)

    await act(async () => useStore.setState({ pureMode: false, view: 'home' }))
    expect(container.querySelector('aside[aria-label="项目与会话"]')).toBe(sidebar)
    expect(tabs?.parentElement?.style.visibility).toBe('visible')
    expect(webview).toEqual({ mounts: 1, unmounts: 0 })
  })

  it.each([false, true])('两种模式都可进入全部管理页面（pureMode=%s）', async (pureMode) => {
    useStore.setState({ pureMode })
    await renderShell()
    const pages: ViewId[] = [
      'projects',
      'sessions',
      'files',
      'tasks',
      'skills',
      'agents',
      'mcp',
      'plugins',
      'quick',
      'memory',
      'knowledge',
      'audit',
      'settings'
    ]
    for (const view of pages) {
      let button = container.querySelector(`[data-workspace-view="${view}"]`)
      if (!button) {
        await click(container.querySelector('button[aria-label="资源与设置"]'))
        button = container.querySelector(`[data-workspace-view="${view}"]`)
      }
      await click(button)
      const state = useStore.getState()
      expect(pureMode ? state.pureView : state.view).toBe(view)
    }
    await click(container.querySelector('[data-workspace-view="home"]'))
    expect(pureMode ? useStore.getState().pureView : useStore.getState().view).toBe('home')
  })

  it('顶部模式切换不替换侧栏或网页节点', async () => {
    const setPure = vi.fn((pureMode: boolean) => useStore.setState({ pureMode }))
    useStore.setState({ setPure })
    await renderShell()
    const sidebar = container.querySelector('aside[aria-label="项目与会话"]')
    const tabs = container.querySelector('[data-testid="web-tabs"]')
    await click(container.querySelector('button[aria-label="切换到纯净模式"]'))
    expect(setPure).toHaveBeenCalledWith(true)
    expect(container.querySelector('aside[aria-label="项目与会话"]')).toBe(sidebar)
    expect(container.querySelector('[data-testid="web-tabs"]')).toBe(tabs)
    await click(container.querySelector('button[aria-label="切换到网页模式"]'))
    expect(setPure).toHaveBeenLastCalledWith(false)
    expect(webview.mounts).toBe(1)
  })

  it.each([false, true])('平台与账号入口定位到正确设置分组（pureMode=%s）', async (pureMode) => {
    useStore.setState({ pureMode })
    await renderShell()
    await click(container.querySelector('button[title="管理平台与账号"]'))
    const state = useStore.getState()
    expect(pureMode ? state.pureView : state.view).toBe('settings')
    expect(state.settingsSection).toBe('platforms')
  })

  it('命令面板新建会话沿用当前模式和平台', async () => {
    const createSession = vi.fn().mockResolvedValue(null)
    const setPure = vi.fn()
    useStore.setState({
      pureMode: false,
      view: 'settings',
      providers: [
        {
          id: 'deepseek',
          name: 'DeepSeek',
          home: 'https://chat.deepseek.com',
          builtIn: true,
          enabled: true,
          accounts: [],
          adapter: {
            input: [],
            send: [],
            messages: [],
            bubble: [],
            streamingFlag: [],
            newChat: [],
            loginFlag: []
          }
        }
      ],
      createSession,
      setPure
    })
    await renderShell()
    await act(async () => window.dispatchEvent(new CustomEvent('lidow:command')))
    const button = [...container.querySelectorAll('button')].find((item) =>
      item.textContent?.includes('新建任务')
    )
    await click(button ?? null)
    expect(createSession).toHaveBeenCalledWith('deepseek')
    expect(setPure).not.toHaveBeenCalled()
    expect(useStore.getState().view).toBe('home')
  })

  it('命令面板打开工具时仅委托 openAux，不重复控制页面导航', async () => {
    const openAux = vi.fn()
    const setView = vi.fn()
    const setPureView = vi.fn()
    useStore.setState({ pureMode: true, pureView: 'settings', openAux, setView, setPureView })
    await renderShell()
    await act(async () => window.dispatchEvent(new CustomEvent('lidow:command')))
    const button = [...container.querySelectorAll('button')].find((item) =>
      item.textContent?.includes('打开文件面板')
    )
    await click(button ?? null)
    expect(openAux).toHaveBeenCalledWith('files')
    expect(setView).not.toHaveBeenCalled()
    expect(setPureView).not.toHaveBeenCalled()
  })
})

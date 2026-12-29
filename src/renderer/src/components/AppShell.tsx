import { useEffect, useRef, useState } from 'react'
import { useStore, useActiveProject } from '../store'
import { api } from '../api'
import { ChatPanel } from './ChatPanel'
import { WebTabs } from './WebTabs'
import { PureModeShell, WORKSPACE_NAV } from './PureModeShell'
import { RightDock } from './RightDock'
import { HelpPanel } from './HelpPanel'
import { UpdatePrompt } from './UpdatePrompt'
import { CommandPalette } from './CommandPalette'
import { WhalePet } from './WhalePet'
import { SkillsView } from './SkillsView'
import {
  SessionsView,
  FilesView,
  TasksView,
  PluginsView,
  MemoryView,
  KnowledgeView,
  AuditView,
  SettingsView,
  AgentsView,
  McpView,
  QuickCommandsView,
  ProjectsView
} from './views'
import {
  IconPure,
  IconChevronRight,
  IconFolder,
  IconDownload,
  IconHelp,
  IconTerminal,
  IconPanelRight,
  IconGlobe,
  IconList,
  IconDiff,
  IconTrash
} from './icons'
import { WindowControls } from './TitleBar'

export function PanelHeader({
  title,
  children
}: {
  title: string
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className="flex h-10 shrink-0 items-center gap-2 border-b px-4"
      style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}
    >
      <span className="text-meta flex-1 truncate font-medium">{title}</span>
      {children}
    </div>
  )
}

/** 自动重试与等待状态不再依赖一闪而过的通知。 */
function TaskStatusBanner(): React.JSX.Element | null {
  const sessionId = useStore((s) => s.activeSession?.id ?? '')
  const status = useStore((s) => (sessionId ? s.taskStatus[sessionId] : undefined))
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!status) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [status?.phase, status?.until])
  if (!status) return null
  const left = status.until > now ? Math.ceil((status.until - now) / 1000) : 0
  return (
    <div className="workspace-task-banner" role="status">
      <span className="workspace-status-dot" />
      <span className="truncate">{status.message}</span>
      {left > 0 && (
        <span className="ml-auto shrink-0 tabular-nums">
          {status.phase === 'retry' ? `${left}s 后继续` : `${left}s`}
        </span>
      )}
    </div>
  )
}

/** 窗口头在两种模式下保持位置、尺寸和上下文不变。 */
function WorkspaceHeader(): React.JSX.Element {
  const pureMode = useStore((s) => s.pureMode)
  const view = useStore((s) => (s.pureMode ? s.pureView : s.view))
  const project = useActiveProject()
  const sidebarWidth = useStore((s) => s.sidebarWidth)
  const title = useStore((s) => s.activeSession?.title)
  const providerName = useStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.providerName)
  const setPure = useStore((s) => s.setPure)
  const stopAll = useStore((s) => s.stopAll)
  const running = useStore(
    (s) =>
      s.runningSessionIds.length > 0 ||
      Boolean(
        s.streamingText ||
        s.thinkingText ||
        (s.activeSession && s.pendingReplySessionId === s.activeSession.id)
      )
  )
  const pageName =
    WORKSPACE_NAV.flatMap((group) => group.items).find((item) => item.id === view)?.label ??
    '工作台'

  return (
    <header className="workspace-header">
      <div className="workspace-brand" style={{ width: sidebarWidth }}>
        <span className="workspace-brand-mark">L</span>
        <span className="font-semibold">Lidow</span>
        <span className="workspace-caption ml-auto">编程工作台</span>
      </div>
      <div className="workspace-context" aria-label="当前工作上下文">
        <span className="workspace-context-project" title={project?.root}>
          {project?.name ?? '未打开项目'}
        </span>
        <IconChevronRight size={12} className="shrink-0 opacity-40" />
        <span className="workspace-context-title" title={view === 'home' ? title : pageName}>
          {view === 'home' ? title || '工作台' : pageName}
        </span>
        {view === 'home' && providerName && (
          <span className="workspace-provider-label">{providerName}</span>
        )}
      </div>
      <div className="workspace-header-actions">
        <span className="workspace-run-state" data-running={running} role="status">
          <span className="workspace-status-dot" />
          {running ? '任务运行中' : '就绪'}
        </span>
        {running && (
          <button className="btn btn-sm btn-danger" onClick={() => void stopAll()}>
            全部停止
          </button>
        )}
        <div className="workspace-mode-switch" role="group" aria-label="工作台模式">
          <button
            aria-label="切换到纯净模式"
            aria-pressed={pureMode}
            onClick={() => setPure(true)}
            title="纯净模式：原生对话与工具"
          >
            <IconPure size={14} />
            <span>纯净</span>
          </button>
          <button
            aria-label="切换到网页模式"
            aria-pressed={!pureMode}
            onClick={() => setPure(false)}
            title="网页模式：平台原生页面与账号登录"
          >
            <IconGlobe size={14} />
            <span>网页</span>
          </button>
        </div>
        <TopActions />
      </div>
      <WindowControls />
    </header>
  )
}

/** 集中项目工具与应用菜单，避免一排没有分组的图标。 */
function TopActions(): React.JSX.Element {
  const activeSession = useStore((s) => s.activeSession)
  const auxPanel = useStore((s) => s.auxPanel)
  const openAux = useStore((s) => s.openAux)
  const closeAux = useStore((s) => s.closeAux)
  const project = useActiveProject()
  const [helpOpen, setHelpOpen] = useState(false)
  const [openMenu, setOpenMenu] = useState<'project' | 'app' | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!openMenu) return
    const onDown = (e: MouseEvent): void => {
      if (!menuRef.current?.contains(e.target as Node)) setOpenMenu(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpenMenu(null)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [openMenu])

  const exportMd = async (): Promise<void> => {
    if (!activeSession) {
      useStore.getState().notice('当前没有会话可导出', 'warn')
      return
    }
    try {
      const file = await api.exportSession(activeSession.id)
      useStore.getState().notice(`已导出：${file}`)
      await api.revealPath(file)
    } catch (e) {
      useStore.getState().notice(`导出失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }

  return (
    <>
      <div className="workspace-tool-group" role="group" aria-label="工作台工具">
        {(
          [
            { id: 'files', label: '文件面板', icon: IconPanelRight },
            { id: 'tasks', label: '侧边任务', icon: IconList },
            { id: 'terminal', label: '终端 (Ctrl `)', icon: IconTerminal },
            { id: 'review', label: '文件审阅', icon: IconDiff }
          ] as const
        ).map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            className="workspace-icon-button"
            title={label}
            aria-label={label}
            aria-pressed={auxPanel === id}
            onClick={() => (auxPanel === id ? closeAux() : openAux(id))}
          >
            <Icon size={16} />
          </button>
        ))}
      </div>
      <div ref={menuRef} className="workspace-app-tools">
        <button
          className="workspace-icon-button"
          title="项目与导出"
          aria-label="项目与导出"
          aria-expanded={openMenu === 'project'}
          onClick={() => setOpenMenu(openMenu === 'project' ? null : 'project')}
        >
          <IconFolder size={16} />
        </button>
        <button
          className="workspace-icon-button"
          title="应用菜单与帮助"
          aria-label="应用菜单与帮助"
          aria-expanded={openMenu === 'app'}
          onClick={() => setOpenMenu(openMenu === 'app' ? null : 'app')}
        >
          <IconHelp size={16} />
        </button>
        {openMenu && (
          <div className="workspace-popover workspace-app-menu">
            {openMenu === 'project' ? (
              <>
                <div className="workspace-section-label">打开项目于</div>
                {[
                  { id: 'explorer', label: '资源管理器' },
                  { id: 'vscode', label: 'VS Code' },
                  { id: 'pycharm', label: 'PyCharm' },
                  { id: 'terminal', label: '系统终端' }
                ].map((item) => (
                  <button
                    key={item.id}
                    className="workspace-menu-item"
                    disabled={!project}
                    onClick={() => {
                      setOpenMenu(null)
                      if (project)
                        void api.openInApp(item.id, project.root).then((ok) => {
                          if (!ok)
                            useStore
                              .getState()
                              .notice(`无法启动 ${item.label}（可能未安装或不在 PATH 中）`, 'warn')
                        })
                    }}
                  >
                    <IconFolder size={14} />
                    {item.label}
                  </button>
                ))}
                <div className="divider-soft my-1" />
                <button
                  className="workspace-menu-item"
                  disabled={!activeSession}
                  onClick={() => {
                    setOpenMenu(null)
                    void exportMd()
                  }}
                >
                  <IconDownload size={14} />
                  导出当前会话
                </button>
              </>
            ) : (
              <>
                <div className="workspace-section-label">编辑</div>
                <div className="workspace-edit-grid">
                  {(
                    [
                      ['undo', '撤销'],
                      ['redo', '重做'],
                      ['cut', '剪切'],
                      ['copy', '复制'],
                      ['paste', '粘贴'],
                      ['selectAll', '全选']
                    ] as const
                  ).map(([action, label]) => (
                    <button
                      key={action}
                      className="workspace-menu-item"
                      onClick={() => {
                        setOpenMenu(null)
                        void api.editAction(action)
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="divider-soft my-1" />
                <button
                  className="workspace-menu-item"
                  onClick={() => {
                    setOpenMenu(null)
                    setHelpOpen(true)
                  }}
                >
                  帮助与快捷键
                </button>
                <button
                  className="workspace-menu-item"
                  onClick={() => {
                    setOpenMenu(null)
                    void useStore.getState().checkUpdate(true)
                  }}
                >
                  检查更新
                </button>
                <button
                  className="workspace-menu-item"
                  onClick={() => {
                    setOpenMenu(null)
                    void api.openExternal('https://github.com/cv-superding/lidow')
                  }}
                >
                  GitHub 仓库
                </button>
                <button
                  className="workspace-menu-item"
                  onClick={() => {
                    setOpenMenu(null)
                    useStore.getState().notice(`Lidow ${useStore.getState().version}`, 'info')
                  }}
                >
                  关于 Lidow
                </button>
                <div className="divider-soft my-1" />
                <button className="workspace-menu-item" onClick={() => void api.quit()}>
                  退出 Lidow
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {helpOpen && <HelpPanel onClose={() => setHelpOpen(false)} />}
    </>
  )
}

function WorkspaceStatusBar(): React.JSX.Element {
  const project = useActiveProject()
  const pureMode = useStore((s) => s.pureMode)
  const tab = useStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  return (
    <footer className="workspace-statusbar">
      <span className="flex min-w-0 items-center gap-1.5" title={project?.root}>
        <IconFolder size={12} />
        <span className="truncate">{project?.root ?? '尚未选择工作目录'}</span>
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-3">
        {tab && (
          <span className="workspace-connection" data-connected={tab.connected}>
            <span className="workspace-status-dot" />
            {tab.providerName} · {tab.loggedIn ? tab.accountName || '已登录' : '请登录'}
          </span>
        )}
        <span>{pureMode ? '纯净对话' : '平台网页'}</span>
        <button onClick={() => window.dispatchEvent(new CustomEvent('lidow:command'))}>
          Ctrl K 命令
        </button>
      </span>
    </footer>
  )
}

function PureModeSuggestion(): React.JSX.Element | null {
  const open = useStore((s) => s.pureSuggestion)
  const dismiss = useStore((s) => s.dismissPureSuggestion)
  const setPure = useStore((s) => s.setPure)
  if (!open) return null
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center px-6"
      style={{ background: 'rgba(9,12,18,.42)' }}
    >
      <div
        className="workspace-dialog w-full max-w-[388px]"
        role="dialog"
        aria-modal="true"
        aria-label="项目已初始化"
      >
        <div className="px-5 pb-4 pt-5">
          <div className="flex items-center gap-2.5">
            <span className="workspace-project-icon">
              <IconPure size={18} />
            </span>
            <div>
              <div className="text-[15px] font-semibold">项目已初始化</div>
              <div className="workspace-caption mt-1">可以开始第一个任务了</div>
            </div>
          </div>
          <p className="mt-4 text-[13px] leading-relaxed" style={{ color: 'var(--text-dim)' }}>
            进入纯净模式，专注原生对话与工具结果。项目、会话与资源入口保持不变。
          </p>
          <p className="workspace-caption mt-3">
            之后随时可以在顶部切换纯净 / 网页模式，登录状态会保留。
          </p>
        </div>
        <div className="workspace-dialog-actions">
          <button className="btn btn-sm btn-ghost" onClick={dismiss}>
            稍后再说
          </button>
          <button
            className="btn btn-sm btn-primary"
            onClick={() => {
              dismiss()
              setPure(true)
            }}
          >
            进入纯净模式
          </button>
        </div>
      </div>
    </div>
  )
}

/** 删除会话：保留桌面与 Web 版共用的确认入口。 */
export function SessionDeleteDialog(): React.JSX.Element | null {
  const req = useStore((s) => s.sessionDelete)
  const cancel = useStore((s) => s.cancelSessionDelete)
  const perform = useStore((s) => s.performSessionDelete)
  if (!req) return null
  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center px-6"
      style={{ background: 'rgba(9,12,18,.42)' }}
    >
      <div
        className="workspace-dialog w-full max-w-[388px]"
        role="dialog"
        aria-modal="true"
        aria-label="删除会话"
      >
        <div className="px-5 pb-4 pt-5">
          <div className="flex items-center gap-2.5">
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
              style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
            >
              <IconTrash size={16} />
            </span>
            <div className="min-w-0">
              <div className="text-[15px] font-semibold">删除会话</div>
              <div className="workspace-caption mt-1 truncate">{req.title}</div>
            </div>
          </div>
          <div className="mt-4 text-[13px] leading-relaxed" style={{ color: 'var(--text-dim)' }}>
            {req.hasWebChat ? (
              <>
                本地记录和{' '}
                <span style={{ color: 'var(--text)' }}>{req.providerName} 网页端对话</span>
                会一起删除。
              </>
            ) : (
              <>该会话还没有关联网页端对话，只会移除本地记录。</>
            )}
          </div>
          <div className="workspace-caption mt-3 leading-relaxed">
            网页端删除失败时，本地记录仍会移除；操作不可恢复。
          </div>
        </div>
        <div className="workspace-dialog-actions">
          <button className="btn btn-sm btn-ghost" onClick={cancel}>
            取消
          </button>
          <button className="btn btn-sm btn-danger" onClick={() => void perform()}>
            删除
          </button>
        </div>
      </div>
    </div>
  )
}

function ConfirmOverlay(): React.JSX.Element {
  const confirmRequest = useStore((s) => s.confirmRequest)
  const answerConfirm = useStore((s) => s.answerConfirm)
  const sessions = useStore((s) => s.sessions)
  const activeSession = useStore((s) => s.activeSession)
  if (!confirmRequest) return <></>
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-10 z-50 flex justify-center px-4">
      <div className="workspace-dialog pointer-events-auto w-full max-w-[520px] p-4">
        <div className="mb-2 flex items-center gap-2">
          <span
            className="flex h-5 w-5 items-center justify-center rounded-full text-[12px] font-bold"
            style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
          >
            !
          </span>
          <span className="text-[14px] font-semibold">危险操作需要确认</span>
          {confirmRequest.sessionId && confirmRequest.sessionId !== activeSession?.id && (
            <span className="workspace-caption ml-2">
              来自「{sessions.find((s) => s.id === confirmRequest.sessionId)?.title ?? '其他会话'}」
            </span>
          )}
        </div>
        <div
          className="mb-3 max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-md px-2 py-2 text-[13px] leading-relaxed"
          style={{ color: 'var(--text-dim)', background: 'var(--surface-sunken)' }}
        >
          {confirmRequest.reason}
        </div>
        <div className="flex justify-end gap-2">
          <button className="btn btn-sm btn-outline" onClick={() => void answerConfirm(false)}>
            拒绝
          </button>
          <button className="btn btn-sm btn-danger" onClick={() => void answerConfirm(true)}>
            允许执行
          </button>
        </div>
      </div>
    </div>
  )
}

export function AppShell(): React.JSX.Element {
  const booted = useStore((s) => s.booted)
  const view = useStore((s) => s.view)
  const pureMode = useStore((s) => s.pureMode)
  const pureView = useStore((s) => s.pureView)
  const notices = useStore((s) => s.notices)
  const confirmRequest = useStore((s) => s.confirmRequest)
  useEffect(() => {
    void useStore.getState().boot()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing) return
      const st = useStore.getState()
      if (e.ctrlKey && e.key === '`') {
        e.preventDefault()
        st.toggleAux('terminal')
        return
      }
      const mod = e.ctrlKey || e.metaKey
      if (!mod) return
      const key = e.key.toLowerCase()
      if (!e.altKey && !e.shiftKey && key === 'n') {
        e.preventDefault()
        const pid =
          st.tabs.find((t) => t.id === st.activeTabId)?.providerId ??
          st.activeSession?.providerId ??
          st.providers[0]?.id
        if (pid) void st.createSession(pid).catch(() => undefined)
        return
      }
      if (e.altKey && key === 'e') {
        e.preventDefault()
        st.openAux('files')
      } else if (e.shiftKey && key === 'g') {
        e.preventDefault()
        st.openAux('review')
      } else if (e.shiftKey && key === 'j') {
        e.preventDefault()
        st.openAux('terminal')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!booted)
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-3"
        style={{ background: 'var(--bg)' }}
      >
        <span className="workspace-brand-mark">L</span>
        <span className="workspace-caption" role="status">
          正在启动工作台…
        </span>
      </div>
    )

  const activeView = pureMode ? pureView : view
  const showManager = activeView !== 'home'
  const onWorkbench = !showManager

  return (
    <div
      className="workspace-app flex h-full flex-col overflow-hidden"
      data-mode={pureMode ? 'pure' : 'web'}
    >
      <WorkspaceHeader />
      <TaskStatusBanner />
      <div className="relative flex min-h-0 flex-1">
        <PureModeShell />
        <main className="workspace-main relative min-w-0 flex-1">
          {/* 必须固定树位置、保持 guest 在视口中：仅切换 visibility，不重建或离屏移动 webview。 */}
          <div
            className="workspace-web-host h-full"
            style={{
              position: 'relative',
              zIndex: 0,
              visibility: pureMode || view !== 'home' ? 'hidden' : 'visible'
            }}
          >
            <WebTabs />
          </div>
          {pureMode && !showManager && (
            <div className="workspace-chat absolute inset-0 z-10">
              <ChatPanel mode="pure" />
            </div>
          )}
          {showManager && (
            <div className="workspace-manager absolute inset-0 z-10">
              {activeView === 'projects' && <ProjectsView />}
              {activeView === 'sessions' && <SessionsView />}
              {activeView === 'files' && <FilesView />}
              {activeView === 'tasks' && <TasksView />}
              {activeView === 'skills' && <SkillsView />}
              {activeView === 'agents' && <AgentsView />}
              {activeView === 'mcp' && <McpView />}
              {activeView === 'plugins' && <PluginsView />}
              {activeView === 'quick' && <QuickCommandsView />}
              {activeView === 'memory' && <MemoryView />}
              {activeView === 'knowledge' && <KnowledgeView />}
              {activeView === 'audit' && <AuditView />}
              {activeView === 'settings' && <SettingsView />}
            </div>
          )}
        </main>
        {onWorkbench && <RightDock />}
      </div>
      <WorkspaceStatusBar />
      {onWorkbench && <WhalePet />}
      <UpdatePrompt />
      <PureModeSuggestion />
      <SessionDeleteDialog />
      {confirmRequest && !(pureMode && pureView === 'home') && <ConfirmOverlay />}
      <CommandPalette />
      <div
        className="pointer-events-none fixed bottom-10 right-4 z-50 flex max-w-[min(440px,90vw)] flex-col gap-2"
        aria-live="polite"
      >
        {notices.slice(-3).map((n, i) => (
          <div key={`${n.ts}-${i}`} className="workspace-notice" data-level={n.level}>
            <span className="workspace-status-dot" />
            <span>{n.message}</span>
            {n.actionUrl && (
              <button
                type="button"
                className="pointer-events-auto ml-1 shrink-0 underline underline-offset-2"
                onClick={() => {
                  void api
                    .openExternal(n.actionUrl!)
                    .then((ok) => {
                      if (!ok) useStore.getState().notice('无法在当前浏览器打开链接', 'warn')
                    })
                    .catch(() => useStore.getState().notice('无法在当前浏览器打开链接', 'warn'))
                }}
              >
                {n.actionLabel ?? '在新标签页打开'}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

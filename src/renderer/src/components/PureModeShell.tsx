import { useEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_ACCOUNT_ID, useStore, useActiveProject, type ViewId } from '../store'
import { filterSessionList } from '../sessionFilter'
import { api } from '../api'
import { ResizeHandle } from './ResizeHandle'
import {
  RAIL_ICONS,
  IconPlus,
  IconSearch,
  IconClose,
  IconSettings,
  IconChevronDown,
  IconChevronRight,
  IconFolder,
  IconEdit,
  IconTrash,
  IconHome,
  IconList,
  IconGlobe
} from './icons'

/** 侧栏、顶部上下文和命令面板共用页面名称；两种模式保留相同的管理入口。 */
export const WORKSPACE_NAV: { label: string; items: { id: ViewId; label: string }[] }[] = [
  {
    label: '项目',
    items: [
      { id: 'home', label: '工作台' },
      { id: 'projects', label: '工作区' },
      { id: 'sessions', label: '全部会话' },
      { id: 'files', label: '文件' },
      { id: 'tasks', label: '任务看板' }
    ]
  },
  {
    label: '能力',
    items: [
      { id: 'skills', label: '技能' },
      { id: 'agents', label: '子代理' },
      { id: 'mcp', label: 'MCP 服务' },
      { id: 'plugins', label: '插件市场' },
      { id: 'quick', label: '快捷指令' }
    ]
  },
  {
    label: '上下文与管理',
    items: [
      { id: 'memory', label: '记忆' },
      { id: 'knowledge', label: '知识库' },
      { id: 'audit', label: '操作审计' },
      { id: 'settings', label: '设置' }
    ]
  }
]

function relTime(ts: number): string {
  const m = Math.floor((Date.now() - ts) / 60000)
  if (m < 1) return '刚刚'
  if (m < 60) return `${m}分`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}小时`
  const d = Math.floor(h / 24)
  if (d === 1) return '昨天'
  if (d < 7) return `${d}天`
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}

function ProjectMenu({ onManage }: { onManage?: () => void }): React.JSX.Element {
  const projects = useStore((s) => s.projects)
  const activeProjectId = useStore((s) => s.activeProjectId)
  const openProject = useStore((s) => s.openProject)
  const active = projects.find((x) => x.id === activeProjectId) ?? null
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div ref={boxRef} className="workspace-project">
      <button
        className="workspace-project-trigger"
        onClick={() => setOpen((v) => !v)}
        aria-label="切换项目"
        aria-expanded={open}
        title={active?.root ?? '选择一个工作目录'}
      >
        <span className="workspace-project-icon">
          <IconFolder size={18} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{active?.name ?? '打开一个项目'}</span>
          <span className="workspace-caption block truncate">
            {active?.missing ? '目录不可用，请重新选择' : (active?.root ?? '选择本地工作目录')}
          </span>
        </span>
        <IconChevronDown size={13} className="shrink-0 opacity-60" />
      </button>
      {open && (
        <div className="workspace-popover workspace-project-menu">
          <div className="workspace-section-label">已打开项目</div>
          {projects.length === 0 && (
            <p className="workspace-menu-hint">还没有项目，先选择一个工作目录。</p>
          )}
          {projects.map((p) => (
            <button
              key={p.id}
              className="workspace-project-option"
              aria-current={p.id === activeProjectId ? 'true' : undefined}
              disabled={p.missing}
              onClick={() => {
                setOpen(false)
                if (p.id === activeProjectId) return
                if (
                  useStore.getState().streamingText &&
                  !window.confirm('当前任务仍在生成，切换项目会中断它。继续？')
                )
                  return
                void openProject(p.root)
              }}
            >
              <IconFolder size={14} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{p.name}</span>
                <span className="workspace-caption block truncate">{p.root}</span>
              </span>
              {p.id === activeProjectId && <span className="workspace-caption">当前</span>}
            </button>
          ))}
          <div className="divider-soft my-1" />
          <button
            className="workspace-menu-item"
            onClick={() => {
              setOpen(false)
              void api.pickDirectory().then((dir) => dir && void openProject(dir))
            }}
          >
            <IconPlus size={14} /> 打开其他目录…
          </button>
          {onManage && (
            <button
              className="workspace-menu-item"
              data-workspace-view="projects"
              onClick={() => {
                setOpen(false)
                onManage()
              }}
            >
              <IconFolder size={14} /> 管理工作区
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** 两种桌面模式共用的固定侧栏。主区的 WebTabs 始终由 AppShell 常驻挂载。 */
export function PureModeShell({
  web = false,
  onLogin
}: {
  web?: boolean
  onLogin?: () => void
} = {}): React.JSX.Element {
  const sessions = useStore((s) => s.sessions)
  const activeSession = useStore((s) => s.activeSession)
  const providers = useStore((s) => s.providers)
  const project = useActiveProject()
  const pureMode = useStore((s) => s.pureMode)
  const view = useStore((s) => s.view)
  const pureView = useStore((s) => s.pureView)
  const sidebarWidth = useStore((s) => s.sidebarWidth)
  const setSidebarWidth = useStore((s) => s.setSidebarWidth)
  const requestSessionDelete = useStore((s) => s.requestSessionDelete)
  const activeTab = useStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameText, setRenameText] = useState('')
  const renameCancelled = useRef(false)
  const [query, setQuery] = useState('')
  const [resourcesOpen, setResourcesOpen] = useState(false)
  const resourcesRef = useRef<HTMLDivElement>(null)
  const [providerId, setProviderId] = useState(() => {
    const s = useStore.getState()
    const tab = s.tabs.find((t) => t.id === s.activeTabId)
    return tab?.providerId ?? s.activeSession?.providerId ?? s.sessions[0]?.providerId ?? ''
  })
  const [, setTick] = useState(0)
  const activeView = pureMode ? pureView : view
  const currentProvider = activeTab?.providerId ?? activeSession?.providerId ?? ''
  const currentAccount = activeTab?.accountId ?? activeSession?.accountId ?? ''
  const accountName = activeTab?.accountName || '默认账号'

  const navigate = (next: ViewId): void => {
    const s = useStore.getState()
    if (s.pureMode) s.setPureView(next)
    else s.setView(next)
    setResourcesOpen(false)
  }

  useEffect(() => {
    if (currentProvider) setProviderId(currentProvider)
  }, [currentProvider])
  useEffect(() => {
    if (!providerId && sessions[0]) setProviderId(sessions[0].providerId)
  }, [providerId, sessions])
  const filtered = useMemo(
    () => filterSessionList(sessions, { query, providerId, currentProvider, currentAccount }),
    [sessions, query, providerId, currentProvider, currentAccount]
  )
  useEffect(() => {
    const timer = window.setInterval(() => setTick((v) => v + 1), 60000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    if (!resourcesOpen) return
    const onDown = (e: MouseEvent): void => {
      if (!resourcesRef.current?.contains(e.target as Node)) setResourcesOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setResourcesOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [resourcesOpen])

  const beginRename = (s: { id: string; title: string }): void => {
    renameCancelled.current = false
    setRenamingId(s.id)
    setRenameText(s.title)
  }
  const commitRename = async (s: { id: string; title: string }): Promise<void> => {
    if (renameCancelled.current) {
      setRenamingId(null)
      return
    }
    const title = renameText.trim()
    setRenamingId(null)
    if (!title || title === s.title) return
    try {
      await api.renameSession(s.id, title)
      await useStore.getState().refreshSessions()
      const active = useStore.getState().activeSession
      if (active?.id === s.id)
        useStore.setState({ activeSession: { ...active, title, titleLocked: true } })
    } catch (e) {
      useStore
        .getState()
        .notice(`重命名失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }
  const switchSession = async (id: string): Promise<void> => {
    navigate('home')
    try {
      await useStore.getState().openSession(id)
      const session = useStore.getState().activeSession
      if (session)
        await useStore
          .getState()
          .openProviderTab(session.providerId, session.id, session.accountId ?? DEFAULT_ACCOUNT_ID)
    } catch (e) {
      useStore
        .getState()
        .notice(`切换会话失败：${e instanceof Error ? e.message : String(e)}`, 'warn')
    }
  }
  const newSession = async (): Promise<void> => {
    navigate('home')
    const pid = providerId || activeSession?.providerId || providers[0]?.id
    if (!pid) {
      useStore.getState().notice('请先在工作台选择一个平台', 'warn')
      return
    }
    try {
      const created = await useStore.getState().createSession(pid)
      if (created)
        await useStore
          .getState()
          .openProviderTab(created.providerId, created.id, created.accountId ?? DEFAULT_ACCOUNT_ID)
    } catch (e) {
      useStore
        .getState()
        .notice(`新建会话失败：${e instanceof Error ? e.message : String(e)}`, 'warn')
    }
  }
  const switchProvider = async (pid: string): Promise<void> => {
    if (!pid || pid === currentProvider) return
    setProviderId(pid)
    const norm = (a?: string): string => a || '__default__'
    const all = useStore.getState().sessions.filter((s) => s.providerId === pid)
    const sameAccount = all.filter((s) => norm(s.accountId) === norm(currentAccount))
    const candidate = (sameAccount.length > 0 ? sameAccount : all).sort(
      (a, b) => b.updatedAt - a.updatedAt
    )[0]
    if (candidate) {
      await switchSession(candidate.id)
      return
    }
    navigate('home')
    try {
      const created = await useStore.getState().createSession(pid)
      if (created)
        await useStore
          .getState()
          .openProviderTab(created.providerId, created.id, created.accountId ?? DEFAULT_ACCOUNT_ID)
    } catch (e) {
      useStore
        .getState()
        .notice(`切换平台失败：${e instanceof Error ? e.message : String(e)}`, 'warn')
    }
  }

  return (
    <aside aria-label="项目与会话" className="workspace-sidebar" style={{ width: sidebarWidth }}>
      <ResizeHandle width={sidebarWidth} onResize={setSidebarWidth} />
      <ProjectMenu onManage={web ? undefined : () => navigate('projects')} />
      <div className="workspace-primary-actions">
        <button className="workspace-new-session" onClick={() => void newSession()}>
          <IconPlus size={16} />
          <span className="flex-1 text-left">新建会话</span>
          <kbd>Ctrl N</kbd>
        </button>
        {!web && (
          <button
            className="workspace-command"
            title="命令面板 (Ctrl K)"
            aria-label="命令面板"
            onClick={() => {
              window.dispatchEvent(new CustomEvent('lidow:command'))
            }}
          >
            <IconSearch size={16} />
          </button>
        )}
      </div>
      {!web && (
        <nav aria-label="工作台导航" className="workspace-main-nav">
          <button
            data-workspace-view="home"
            aria-current={activeView === 'home' ? 'page' : undefined}
            onClick={() => navigate('home')}
          >
            <IconHome size={15} />
            工作台
          </button>
          <button
            data-workspace-view="tasks"
            aria-current={activeView === 'tasks' ? 'page' : undefined}
            onClick={() => navigate('tasks')}
          >
            <IconList size={15} />
            任务看板
          </button>
        </nav>
      )}
      <div className="workspace-sessions-head">
        <span className="workspace-section-label">
          会话 <span className="tabular-nums">{filtered.length}</span>
        </span>
        <button
          className="workspace-icon-button"
          title="清理空会话（新建后未发送的）"
          aria-label="清理空会话"
          onClick={() => {
            if (!project) {
              useStore.getState().notice('请先打开项目，再清理空会话', 'warn')
              return
            }
            void api
              .cleanupEmptySessions(project.id, activeSession?.id)
              .then((n) => {
                void useStore
                  .getState()
                  .refreshSessions()
                  .catch(() => undefined)
                useStore.getState().notice(n > 0 ? `已清理 ${n} 个空会话` : '没有需要清理的空会话')
              })
              .catch((e) =>
                useStore
                  .getState()
                  .notice(`清理失败：${e instanceof Error ? e.message : String(e)}`, 'warn')
              )
          }}
        >
          <IconTrash size={13} />
        </button>
      </div>
      <div className="workspace-session-filters">
        <div className="workspace-provider-filter">
          <IconGlobe size={14} />
          <select
            aria-label="切换会话平台"
            value={providerId}
            onChange={(e) => void switchProvider(e.target.value)}
          >
            <option value="" disabled>
              选择平台
            </option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <span className="workspace-caption truncate" title={accountName}>
            {accountName}
          </span>
        </div>
        <label className="workspace-session-search">
          <IconSearch size={14} />
          <input
            id="pure-search"
            aria-label="搜索会话"
            placeholder="搜索会话…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <div className="workspace-session-list stable-gutter">
        {filtered.length === 0 && (
          <div className="workspace-empty-sessions">
            <span>{query.trim() ? '没有匹配的会话' : '从一个新会话开始'}</span>
            <span className="workspace-caption">
              {query.trim() ? '试试其他关键词' : '选择平台，把任务交给 Lidow'}
            </span>
          </div>
        )}
        {(['今天', '更早'] as const).map((groupLabel) => {
          const rows = filtered.filter((x) =>
            groupLabel === '今天'
              ? new Date(x.updatedAt).toDateString() === new Date().toDateString()
              : new Date(x.updatedAt).toDateString() !== new Date().toDateString()
          )
          if (!rows.length) return null
          return (
            <section key={groupLabel} aria-label={`${groupLabel}的会话`}>
              <div className="workspace-session-group">
                {groupLabel}
                <span>{rows.length}</span>
              </div>
              {rows.map((s) => (
                <div
                  key={s.id}
                  className="workspace-session"
                  data-active={activeSession?.id === s.id}
                >
                  <span
                    className="workspace-session-mark"
                    title={providers.find((p) => p.id === s.providerId)?.name}
                  >
                    {(providers.find((p) => p.id === s.providerId)?.name ?? '?').slice(0, 1)}
                  </span>
                  {renamingId === s.id ? (
                    <input
                      autoFocus
                      aria-label="会话名称"
                      value={renameText}
                      onChange={(e) => setRenameText(e.target.value)}
                      onFocus={(e) => e.currentTarget.select()}
                      onKeyDown={(e) => {
                        e.stopPropagation()
                        if (e.nativeEvent.isComposing) return
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void commitRename(s)
                        } else if (e.key === 'Escape') {
                          renameCancelled.current = true
                          setRenamingId(null)
                        }
                      }}
                      onBlur={() => void commitRename(s)}
                      className="workspace-rename-input"
                    />
                  ) : (
                    <button
                      className="workspace-session-open"
                      title={s.title}
                      aria-current={activeSession?.id === s.id ? 'true' : undefined}
                      onClick={() => void switchSession(s.id)}
                      onDoubleClick={() => beginRename(s)}
                    >
                      {s.title}
                    </button>
                  )}
                  <span className="workspace-session-meta">
                    <span className="workspace-session-time">{relTime(s.updatedAt)}</span>
                    <span className="workspace-session-tools">
                      <button
                        title="重命名会话"
                        aria-label={`重命名 ${s.title}`}
                        onClick={() => beginRename(s)}
                      >
                        <IconEdit size={13} />
                      </button>
                      <button
                        title="删除会话"
                        aria-label={`删除 ${s.title}`}
                        onClick={() => requestSessionDelete(s)}
                      >
                        <IconClose size={13} />
                      </button>
                    </span>
                  </span>
                </div>
              ))}
            </section>
          )
        })}
      </div>
      <div className="workspace-sidebar-footer">
        {web ? (
          <button className="workspace-resource-trigger" onClick={onLogin}>
            <IconGlobe size={16} />
            <span className="flex-1 text-left">登录平台</span>
            <IconChevronRight size={13} />
          </button>
        ) : (
          <>
            <div ref={resourcesRef} className="relative">
              <button
                className="workspace-resource-trigger"
                aria-label="资源与设置"
                aria-expanded={resourcesOpen}
                data-active={activeView !== 'home' && activeView !== 'tasks'}
                onClick={() => setResourcesOpen((v) => !v)}
              >
                <IconSettings size={16} />
                <span className="flex-1 text-left">资源与设置</span>
                <IconChevronDown size={13} className={resourcesOpen ? '' : 'rotate-180'} />
              </button>
              {resourcesOpen && (
                <nav
                  aria-label="资源与设置导航"
                  className="workspace-popover workspace-resources-menu"
                >
                  {WORKSPACE_NAV.map((group) => (
                    <div key={group.label}>
                      <div className="workspace-section-label">{group.label}</div>
                      <div className="workspace-resources-grid">
                        {group.items
                          .filter((item) => item.id !== 'home')
                          .map((item) => {
                            const Icon = RAIL_ICONS[item.id]
                            return (
                              <button
                                key={item.id}
                                className="workspace-menu-item"
                                data-workspace-view={item.id}
                                aria-current={activeView === item.id ? 'page' : undefined}
                                onClick={() => navigate(item.id)}
                              >
                                <Icon size={15} />
                                <span className="truncate">{item.label}</span>
                              </button>
                            )
                          })}
                      </div>
                    </div>
                  ))}
                </nav>
              )}
            </div>
            <button
              className="workspace-account-trigger"
              onClick={() => {
                useStore.setState({ settingsSection: 'platforms' })
                navigate('settings')
              }}
              title="管理平台与账号"
            >
              <span className="workspace-account-avatar">
                {(activeTab?.providerName ?? 'L').slice(0, 1)}
              </span>
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate">{activeTab?.providerName ?? '平台与账号'}</span>
                <span className="workspace-caption block truncate">
                  {activeTab ? accountName : '管理登录与独立账号'}
                </span>
              </span>
              <IconChevronRight size={13} />
            </button>
          </>
        )}
      </div>
    </aside>
  )
}

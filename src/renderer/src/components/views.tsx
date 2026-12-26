import { useEffect, useMemo, useRef, useState } from 'react'
import { useActiveProject, useStore } from '../store'
import { api } from '../api'
import type {
  AgentMeta,
  AppSettings,
  InstalledPlugin,
  MarketPlugin,
  ProjectInfo,
  QuickCommand,
  TaskItem
} from '@shared/types'
import {
  IconPlus,
  IconRefresh,
  IconTrash,
  IconCheck,
  IconFolder,
  IconFolderOpen,
  IconFile,
  IconSearch,
  IconHand,
  IconGlobe,
  IconCopy,
  IconSpark,
  IconStar,
  IconChevronRight
} from './icons'
import { PdfPreview } from './PdfPreview'

/** 统一页面骨架：标题区 + 滚动内容
 *  只做纯淡入、不做位移：此前 anim-view（fadeUp 上移 6px）叠外层淡入，
 *  切页时整块内容先上移再落位，就是用户感到的"顿一下"。 */
export function Page({
  title,
  subtitle,
  children,
  actions
}: {
  title: string
  subtitle?: string
  children: React.ReactNode
  actions?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="anim-fade-quick flex h-full flex-col" style={{ background: 'var(--bg)' }}>
      <div className="stable-gutter flex-1 overflow-y-auto">
        <div className="w-full px-7 pb-10 pt-[22px]">
          <div className="mb-4 flex flex-wrap items-start gap-3">
            <div className="min-w-0">
              <div className="text-title truncate">{title}</div>
              {subtitle && (
                <div className="mt-1 truncate text-[12px]" style={{ color: 'var(--text-hint)' }}>
                  {subtitle}
                </div>
              )}
            </div>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2 pt-0.5">
              {actions}
            </div>
          </div>
          {children}
        </div>
      </div>
    </div>
  )
}

/** 空状态：图标 + 标题 + 说明 + 可选操作，居中虚线卡片 */
export function Empty({
  icon,
  title,
  hint,
  action
}: {
  icon?: React.ReactNode
  title: string
  hint?: string
  action?: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className="flex flex-col items-center gap-2 rounded-[var(--r-lg)] border border-dashed px-6 py-11 text-center"
      style={{ borderColor: 'var(--border-strong)', background: 'var(--surface)' }}
    >
      {icon && (
        <span
          className="mb-1 flex h-9 w-9 items-center justify-center rounded-[10px]"
          style={{ background: 'var(--surface-sunken)', color: 'var(--text-hint)' }}
        >
          {icon}
        </span>
      )}
      <div className="text-[13px] font-semibold">{title}</div>
      {hint && (
        <div
          className="max-w-[560px] text-balance text-[11.5px] leading-relaxed"
          style={{ color: 'var(--text-hint)' }}
        >
          {hint}
        </div>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

/** 统计块（页面头部概览） */
function Stat({ label, value }: { label: string; value: React.ReactNode }): React.JSX.Element {
  return (
    <div
      className="flex min-w-[120px] flex-col gap-0.5 rounded-[var(--r-md)] border px-3.5 py-2.5"
      style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
    >
      <span className="text-[11px]" style={{ color: 'var(--text-hint)' }}>
        {label}
      </span>
      <span className="text-[18px] font-semibold leading-tight tabular-nums">{value}</span>
    </div>
  )
}

/** 区块标题 */
function SectionTitle({
  children,
  count
}: {
  children: string
  count?: number
}): React.JSX.Element {
  return (
    <div className="mb-2.5 flex items-center gap-2">
      <span className="text-label">{children}</span>
      {typeof count === 'number' && <span className="badge">{count}</span>}
    </div>
  )
}

// ---------------------------------------------------------------- 工作区

export function ProjectsView(): React.JSX.Element {
  const projects = useStore((s) => s.projects)
  const activeProjectId = useStore((s) => s.activeProjectId)
  const openProject = useStore((s) => s.openProject)
  const [busyId, setBusyId] = useState('')
  const [removeTargetId, setRemoveTargetId] = useState<string | null>(null)
  const removeTarget = projects.find((p) => p.id === removeTargetId) ?? null
  const [removeWebChats, setRemoveWebChats] = useState(false)
  const [removing, setRemoving] = useState(false)
  const missingCount = projects.filter((p) => p.missing).length
  const mounted = useRef(false)
  const refreshSeq = useRef(0)
  const refreshProjects = async (): Promise<void> => {
    if (!mounted.current) return
    const seq = ++refreshSeq.current
    const { projects: beforeProjects, activeProjectId: beforeId } = useStore.getState()
    try {
      const st = await api.getAppState()
      const current = useStore.getState()
      // 进页、弹窗和移除共用序号；期间 store 也可能独立切换项目或更新列表。
      if (
        seq !== refreshSeq.current ||
        current.activeProjectId !== beforeId ||
        current.projects !== beforeProjects
      ) {
        return
      }
      useStore.setState({ projects: st.projects, activeProjectId: st.activeProjectId })
    } catch {
      /* 主进程重启中：保留现有列表 */
    }
  }
  // 进入工作区时重新检测目录：用户可能在应用运行时删掉了项目文件夹
  useEffect(() => {
    mounted.current = true
    void refreshProjects()
    return () => {
      mounted.current = false
      refreshSeq.current++
    }
  }, [])
  const pick = async (): Promise<void> => {
    const dir = await api.pickDirectory()
    if (!dir) return
    try {
      await openProject(dir)
    } catch (e) {
      useStore
        .getState()
        .notice(`打开项目失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }
  const relocate = async (p: ProjectInfo): Promise<void> => {
    const dir = await api.pickDirectory()
    if (!dir) return
    setBusyId(p.id)
    try {
      await api.relocateProject(p.id, dir)
      useStore.getState().notice(`已重新绑定项目目录：${dir}`)
    } catch (e) {
      useStore
        .getState()
        .notice(`重新绑定失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setBusyId('')
    }
  }
  const askRemove = (p: ProjectInfo): void => {
    if (p.id === activeProjectId && !p.missing) return
    setRemoveWebChats(false)
    setRemoveTargetId(p.id)
    // 打开弹窗时重新检测一次目录/网页会话数量
    void refreshProjects()
  }
  const confirmRemove = async (): Promise<void> => {
    if (!removeTarget) return
    setRemoving(true)
    try {
      const res = await api.removeProject(removeTarget.id, removeWebChats)
      await refreshProjects()
      await useStore.getState().refreshProviders()
      await useStore.getState().refreshSessions()
      useStore.getState().notice(res.message, res.webFailed ? 'warn' : 'info')
      // 网页对话没删干净时主进程会保留项目，弹窗保持打开以便重试/取消勾选
      if (res.removed) setRemoveTargetId(null)
    } catch (e) {
      useStore.getState().notice(`移除失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setRemoving(false)
    }
  }

  return (
    <>
      <Page
        title="工作区"
        subtitle={`${projects.length} 个项目${missingCount ? ` · ${missingCount} 个目录不存在` : ''} · 切换后会话与工具都按新项目路由`}
        actions={
          <button className="btn btn-primary btn-sm" onClick={() => void pick()}>
            <IconPlus size={12} /> 打开目录
          </button>
        }
      >
        {missingCount > 0 && (
          <div
            className="mb-3 rounded-[var(--r-md)] px-3 py-2.5 text-[11.5px]"
            style={{ background: 'var(--surface-sunken)', color: 'var(--danger)' }}
          >
            有 {missingCount}{' '}
            个项目的目录已被删除或移动。点击「重新选择」绑定新目录，或从列表移除；Lidow
            不会自动重建已删除的目录。
          </div>
        )}
        {projects.length === 0 ? (
          <Empty
            icon={<IconFolderOpen size={18} />}
            title="还没有项目"
            hint="选择一个工作目录作为 AI 的操作边界；之后的文件读写、命令执行都限制在这里。"
            action={
              <button className="btn btn-primary btn-sm" onClick={() => void pick()}>
                选择目录
              </button>
            }
          />
        ) : (
          <div className="space-y-2">
            {projects.map((p) => {
              const active = p.id === activeProjectId
              const missing = Boolean(p.missing)
              return (
                <div key={p.id} className="card flex items-center gap-3 px-4 py-3">
                  <span
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--r-md)]"
                    style={{
                      background: missing ? 'var(--surface-sunken)' : 'var(--accent-soft)',
                      color: missing ? 'var(--danger)' : 'var(--accent)'
                    }}
                  >
                    <IconFolderOpen size={16} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[12.5px] font-medium">{p.name}</span>
                      {active && <span className="badge badge-success">当前项目</span>}
                      {missing && <span className="badge badge-danger">目录不存在</span>}
                    </div>
                    <div
                      className="truncate font-mono text-[10.5px]"
                      style={{ color: 'var(--text-hint)' }}
                    >
                      {p.root}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {missing ? (
                      <button
                        className="btn btn-sm btn-primary"
                        disabled={busyId === p.id}
                        onClick={() => void relocate(p)}
                      >
                        {busyId === p.id ? '选择中…' : '重新选择'}
                      </button>
                    ) : (
                      <>
                        <button
                          className="btn btn-sm btn-outline"
                          onClick={() => {
                            void api.revealPath(p.root).then((ok) => {
                              if (ok) return
                              useStore
                                .getState()
                                .notice('项目目录不存在，请重新选择或从列表移除', 'warn')
                              void refreshProjects()
                            })
                          }}
                        >
                          打开目录
                        </button>
                        <button
                          className="btn btn-sm btn-primary"
                          disabled={active || busyId === p.id}
                          onClick={() => {
                            if (
                              useStore.getState().streamingText &&
                              !window.confirm('当前任务仍在生成，切换项目会中断它。继续？')
                            )
                              return
                            setBusyId(p.id)
                            void openProject(p.root)
                              .catch((e) =>
                                useStore
                                  .getState()
                                  .notice(
                                    `切换项目失败：${e instanceof Error ? e.message : String(e)}`,
                                    'error'
                                  )
                              )
                              .finally(() => setBusyId(''))
                          }}
                        >
                          {active ? '使用中' : busyId === p.id ? '切换中…' : '切换'}
                        </button>
                      </>
                    )}
                    {(!active || missing) && (
                      <button
                        className="btn btn-sm btn-ghost"
                        style={{ color: 'var(--danger)' }}
                        title="从列表移除；可选同时删除网页版会话"
                        onClick={() => askRemove(p)}
                      >
                        移除
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Page>
      {removeTarget && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center px-6"
          style={{ background: 'rgba(9,12,18,.42)', backdropFilter: 'blur(3px)' }}
        >
          <div
            className="anim-pop w-full max-w-[420px] overflow-hidden rounded-[18px]"
            style={{
              background: 'var(--surface-raised)',
              border: '1px solid var(--border-strong)',
              boxShadow: '0 24px 64px rgba(0,0,0,.28)'
            }}
          >
            <div className="px-5 pb-4 pt-5">
              <div className="flex items-center gap-2.5">
                <span
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px]"
                  style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
                >
                  <IconTrash size={15} />
                </span>
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold leading-tight">移除项目</div>
                  <div
                    className="mt-0.5 truncate text-[11.5px]"
                    style={{ color: 'var(--text-hint)' }}
                  >
                    {removeTarget.name}
                  </div>
                </div>
              </div>

              <div
                className="mt-3 truncate rounded-[10px] px-3 py-2 font-mono text-[10px]"
                style={{ background: 'var(--surface-sunken)', color: 'var(--text-hint)' }}
                title={removeTarget.root}
              >
                {removeTarget.root}
              </div>

              <div
                className="mt-3 text-[11.5px] leading-relaxed"
                style={{ color: 'var(--text-dim)' }}
              >
                只从列表移除，不会删除项目文件夹或磁盘文件。
                {removeTarget.missing && ' 该目录当前已不存在。'}
              </div>

              {(removeTarget.webChatCount ?? 0) > 0 ? (
                <label
                  className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-[12px] px-3 py-2.5"
                  style={{ background: 'var(--surface-sunken)' }}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={removeWebChats}
                    disabled={removing}
                    onChange={(e) => setRemoveWebChats(e.target.checked)}
                  />
                  <span className="min-w-0">
                    <span className="block text-[11.5px] font-medium">
                      同时删除网页版 AI 中的 {removeTarget.webChatCount} 个会话
                    </span>
                    <span
                      className="mt-0.5 block text-[10.5px] leading-relaxed"
                      style={{ color: 'var(--text-hint)' }}
                    >
                      删除后不可恢复；纯净模式中对应的会话记录也会一起移除。需要对应平台页面已打开；删除失败时项目会保留，可重试。
                    </span>
                  </span>
                </label>
              ) : (
                <div className="mt-3 text-[11px]" style={{ color: 'var(--text-hint)' }}>
                  没有关联的网页版会话，只会移除列表记录。
                </div>
              )}
            </div>

            <div
              className="flex items-center justify-end gap-2 border-t px-5 py-3"
              style={{ borderColor: 'var(--border-soft)', background: 'var(--surface-sunken)' }}
            >
              <button
                className="btn btn-sm btn-ghost"
                disabled={removing}
                onClick={() => setRemoveTargetId(null)}
              >
                取消
              </button>
              <button
                className="btn btn-sm btn-danger"
                disabled={removing}
                onClick={() => void confirmRemove()}
              >
                {removing ? '处理中…' : '移除'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

// ---------------------------------------------------------------- 会话

export function SessionsView(): React.JSX.Element {
  const sessions = useStore((s) => s.sessions)
  const openSession = useStore((s) => s.openSession)
  const createSession = useStore((s) => s.createSession)
  const providers = useStore((s) => s.providers)
  const refreshSessions = useStore((s) => s.refreshSessions)
  const setView = useStore((s) => s.setView)
  const requestSessionDelete = useStore((s) => s.requestSessionDelete)
  const [query, setQuery] = useState('')
  const [providerFilter, setProviderFilter] = useState('')
  const [newProvider, setNewProvider] = useState('')

  useEffect(() => {
    if (!providers.some((p) => p.id === newProvider)) setNewProvider(providers[0]?.id ?? '')
  }, [providers, newProvider])

  const providerName = useMemo(() => new Map(providers.map((p) => [p.id, p.name])), [providers])
  const filtered = useMemo(
    () =>
      sessions.filter(
        (s) =>
          (!providerFilter || s.providerId === providerFilter) &&
          (!query.trim() || s.title.toLowerCase().includes(query.trim().toLowerCase()))
      ),
    [sessions, providerFilter, query]
  )
  const compacted = sessions.filter((s) => s.compactedTurns > 0).length
  const platformCount = new Set(sessions.map((s) => s.providerId)).size

  const remove = (id: string): void => {
    const session = sessions.find((s) => s.id === id)
    if (session) requestSessionDelete(session)
  }
  const exportMd = (id: string): void => {
    void api
      .exportSession(id)
      .then((path) => useStore.getState().notice(`已导出：${path}`))
      .catch((e) =>
        useStore
          .getState()
          .notice(`导出失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      )
  }

  return (
    <Page
      title="会话"
      subtitle="按项目查看历史任务，可打开、导出或删除"
      actions={
        <>
          <select
            className="field h-8 cursor-pointer"
            style={{ width: 128, flex: '0 0 128px' }}
            value={newProvider}
            onChange={(e) => setNewProvider(e.target.value)}
            title="新建会话使用的平台"
          >
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            className="btn btn-primary btn-sm"
            disabled={!newProvider}
            onClick={() => void createSession(newProvider)}
          >
            <IconPlus size={12} /> 新建会话
          </button>
          <button
            className="btn btn-sm btn-ghost btn-icon"
            title="刷新"
            onClick={() => void refreshSessions()}
          >
            <IconRefresh size={13} />
          </button>
        </>
      }
    >
      <div className="mb-5 grid w-full grid-cols-3 gap-2.5">
        <Stat label="全部会话" value={sessions.length} />
        <Stat label="使用中的平台" value={platformCount} />
        <Stat label="已压缩" value={compacted} />
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1 md:max-w-[360px]">
          <span
            className="absolute left-2.5 top-1/2 -translate-y-1/2"
            style={{ color: 'var(--text-hint)' }}
          >
            <IconSearch size={13} />
          </span>
          <input
            className="field h-9 pl-8"
            placeholder="搜索会话标题…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <select
          className="field h-9 cursor-pointer"
          style={{ width: 140, flex: '0 0 140px' }}
          value={providerFilter}
          onChange={(e) => setProviderFilter(e.target.value)}
        >
          <option value="">全部平台</option>
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <span className="ml-auto text-[11.5px]" style={{ color: 'var(--text-hint)' }}>
          {filtered.length} 个结果
        </span>
      </div>

      {sessions.length === 0 ? (
        <Empty
          title="还没有会话"
          hint="到一个 AI 平台开始第一个任务；会话会自动记录在这里，支持导出 Markdown 与回溯上下文。"
          action={
            <button className="btn btn-primary btn-sm" onClick={() => setView('home')}>
              去工作台开始
            </button>
          }
        />
      ) : filtered.length === 0 ? (
        <Empty
          title="没有匹配的会话"
          hint="换个关键词，或清除平台筛选。"
          action={
            <button
              className="btn btn-sm btn-outline"
              onClick={() => {
                setQuery('')
                setProviderFilter('')
              }}
            >
              清除筛选
            </button>
          }
        />
      ) : (
        <div className="card overflow-hidden p-0">
          <div
            className="flex items-center gap-3 border-b px-4 py-2 text-[10.5px] uppercase tracking-wide"
            style={{ borderColor: 'var(--border)', color: 'var(--text-hint)' }}
          >
            <span className="w-[96px] shrink-0">平台</span>
            <span className="min-w-0 flex-1">标题</span>
            <span className="w-[150px] shrink-0">更新时间</span>
            <span className="w-[128px] shrink-0 text-right">操作</span>
          </div>
          {filtered.map((s) => (
            <div
              key={s.id}
              className="group flex items-center gap-3 border-b px-4 py-2.5 transition-colors duration-[130ms] last:border-b-0 hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-soft)' }}
            >
              <span className="w-[96px] shrink-0">
                <span className="badge badge-accent">
                  {providerName.get(s.providerId) ?? s.providerId}
                </span>
              </span>
              <button className="min-w-0 flex-1 text-left" onClick={() => void openSession(s.id)}>
                <div className="truncate text-[12.5px] font-medium">{s.title}</div>
                <div className="mt-0.5 flex items-center gap-1.5">
                  {s.compactedTurns > 0 && (
                    <span className="badge">已压缩 {s.compactedTurns} 轮</span>
                  )}
                  {s.parentSessionId && <span className="badge">派生会话</span>}
                  {s.compactedTurns === 0 && !s.parentSessionId && (
                    <span className="text-[10.5px]" style={{ color: 'var(--text-hint)' }}>
                      点击打开
                    </span>
                  )}
                </div>
              </button>
              <span
                className="w-[150px] shrink-0 text-[11px] tabular-nums"
                style={{ color: 'var(--text-hint)' }}
              >
                {new Date(s.updatedAt).toLocaleString('zh-CN', {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit'
                })}
              </span>
              <div className="flex w-[128px] shrink-0 justify-end gap-1">
                <button className="btn btn-sm btn-ghost" onClick={() => exportMd(s.id)}>
                  导出
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  style={{ color: 'var(--danger)' }}
                  onClick={() => remove(s.id)}
                >
                  删除
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Page>
  )
}

// ---------------------------------------------------------------- 文件

function TreeNodes({
  nodes,
  depth,
  onOpen,
  selected,
  collapsed,
  onToggle
}: {
  nodes: Awaited<ReturnType<typeof api.readFileTree>>
  depth: number
  onOpen: (p: string) => void
  selected?: string
  collapsed: Set<string>
  onToggle: (p: string) => void
}): React.JSX.Element {
  const sorted = [...nodes].sort((a, b) =>
    a.type === b.type ? a.name.localeCompare(b.name, 'zh-CN') : a.type === 'dir' ? -1 : 1
  )
  return (
    <>
      {sorted.map((n) => {
        const isDir = n.type === 'dir'
        const hasChildren = Boolean(n.children?.length)
        const open = !collapsed.has(n.path)
        return (
          <div key={n.path}>
            <button
              className={`flex w-full items-center gap-1.5 truncate rounded-[var(--r-sm)] py-[5px] pr-2 text-left text-[12.5px] transition-colors duration-[130ms] ${
                selected === n.path ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
              }`}
              style={{
                paddingLeft: 7 + depth * 14,
                color: isDir
                  ? 'var(--text-body)'
                  : selected === n.path
                    ? 'var(--text)'
                    : 'var(--text-dim)'
              }}
              title={isDir && hasChildren ? (open ? '折叠文件夹' : '展开文件夹') : n.name}
              onClick={() => {
                if (isDir && hasChildren) onToggle(n.path)
                else if (!isDir) onOpen(n.path)
              }}
            >
              <span
                className="flex w-3 shrink-0 justify-center"
                style={{ color: 'var(--text-hint)' }}
              >
                {isDir && hasChildren && (
                  <IconChevronRight
                    size={10}
                    className={`transition-transform duration-[120ms] ${open ? 'rotate-90' : ''}`}
                  />
                )}
              </span>
              <span
                style={{
                  color: isDir ? 'var(--accent)' : 'var(--text-hint)',
                  opacity: 0.85
                }}
              >
                {isDir ? <IconFolder size={12} /> : <IconFile size={12} />}
              </span>
              <span className="min-w-0 flex-1 truncate">{n.name}</span>
            </button>
            {isDir && hasChildren && open && (
              <TreeNodes
                nodes={n.children!}
                depth={depth + 1}
                onOpen={onOpen}
                selected={selected}
                collapsed={collapsed}
                onToggle={onToggle}
              />
            )}
          </div>
        )
      })}
    </>
  )
}

export function FilesView(): React.JSX.Element {
  const fileTree = useStore((s) => s.fileTree)
  const selectedFile = useStore((s) => s.selectedFile)
  const setView = useStore((s) => s.setView)
  // 只认活动项目：兜底 projects[0] 会在没选项目时展示另一个项目的文件
  const project = useActiveProject()
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(new Set())
  const toggleDir = (path: string): void => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }
  useEffect(() => {
    setCollapsedDirs(new Set())
  }, [project?.id])
  const formatSize = (size?: number): string => {
    if (size === undefined) return ''
    if (size < 1024) return `${size} B`
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
    return `${(size / 1024 / 1024).toFixed(1)} MB`
  }
  const toFileUrl = (rel: string): string => {
    if (!project) return ''
    const p = `${project.root}/${rel}`.replace(/\\/g, '/')
    return `file:///${encodeURI(p).replace(/#/g, '%23').replace(/\?/g, '%3F')}`
  }

  // 异步文件树/预览必须带序号：快速切项目或连点文件时，旧响应会覆盖新状态
  const treeSeq = useRef(0)
  const previewSeq = useRef(0)
  const refresh = (): void => {
    if (!project) return
    const seq = ++treeSeq.current
    const pid = project.id
    void api
      .readFileTree(pid, '', 3)
      .then((tree) => {
        if (seq === treeSeq.current && useStore.getState().activeProjectId === pid)
          useStore.setState({ fileTree: tree })
      })
      .catch(() => undefined)
  }
  const prevProjectId = useRef<string | null>(null)
  useEffect(() => {
    if (!project) return
    // 切项目后清掉上一个项目的预览，避免路径/内容对不上
    if (prevProjectId.current !== project.id) {
      prevProjectId.current = project.id
      useStore.setState({ selectedFile: null })
    }
    const seq = ++treeSeq.current
    const pid = project.id
    void api
      .readFileTree(pid, '', 3)
      .then((tree) => {
        if (seq === treeSeq.current && useStore.getState().activeProjectId === pid)
          useStore.setState({ fileTree: tree })
      })
      .catch(() => undefined)
  }, [project?.id, project?.root])

  const countFiles = (nodes: typeof fileTree): number =>
    nodes.reduce(
      (n, x) => n + (x.type === 'file' ? 1 : 0) + (x.children ? countFiles(x.children) : 0),
      0
    )

  return (
    <Page
      title="项目文件"
      subtitle={project?.root ?? '未打开项目'}
      actions={
        project ? (
          <>
            <button
              className="btn btn-outline btn-sm"
              onClick={() => void api.revealPath(project.root)}
            >
              <IconFolder size={12} /> 打开目录
            </button>
            <button className="btn btn-sm btn-ghost btn-icon" title="刷新" onClick={refresh}>
              <IconRefresh size={13} />
            </button>
          </>
        ) : undefined
      }
    >
      {!project ? (
        <Empty
          title="未打开项目"
          hint="先在网页里初始化一个工作目录，或到工作台选择一个项目。"
          action={
            <button className="btn btn-primary btn-sm" onClick={() => setView('home')}>
              去工作台
            </button>
          }
        />
      ) : (
        <>
          <div
            className="mb-3 flex flex-wrap items-center gap-2 text-[11.5px]"
            style={{ color: 'var(--text-hint)' }}
          >
            <span className="badge">前 3 层 {countFiles(fileTree)} 个文件</span>
            <span>显示前 3 层目录，点击文件预览内容</span>
            <span className="ml-auto font-mono">{project.root}</span>
          </div>
          <div className="flex h-[calc(100vh-210px)] min-h-[360px] gap-3">
            <div className="card w-[300px] shrink-0 overflow-y-auto p-1.5">
              {fileTree.length === 0 ? (
                <div
                  className="px-3 py-6 text-center text-[11.5px]"
                  style={{ color: 'var(--text-hint)' }}
                >
                  目录为空
                  <div className="mt-2">
                    <button className="btn btn-sm btn-outline" onClick={refresh}>
                      刷新
                    </button>
                  </div>
                </div>
              ) : (
                <TreeNodes
                  nodes={fileTree}
                  depth={0}
                  selected={selectedFile?.path}
                  collapsed={collapsedDirs}
                  onToggle={toggleDir}
                  onOpen={(p) => {
                    const seq = ++previewSeq.current
                    const pid = project.id
                    void api
                      .readFilePreview(pid, p)
                      .then((r) => {
                        if (seq !== previewSeq.current) return
                        if (useStore.getState().activeProjectId !== pid) return
                        useStore.setState({
                          selectedFile: {
                            path: p,
                            content: r.content ?? '',
                            kind: r.kind,
                            dataUrl: r.dataUrl,
                            mime: r.mime,
                            size: r.size
                          }
                        })
                      })
                      .catch((e) =>
                        useStore
                          .getState()
                          .notice(
                            `读取失败：${e instanceof Error ? e.message : String(e)}`,
                            'error'
                          )
                      )
                  }}
                />
              )}
            </div>
            <div className="card min-w-0 flex-1 overflow-auto p-4">
              {selectedFile ? (
                <>
                  <div
                    className="mb-3 flex items-center gap-2 border-b pb-2.5 font-mono text-[11.5px]"
                    style={{ borderColor: 'var(--border-soft)', color: 'var(--text-hint)' }}
                  >
                    <span className="min-w-0 flex-1 truncate">{selectedFile.path}</span>
                    {selectedFile.kind === 'html' && (
                      <button
                        className="btn btn-sm btn-outline shrink-0"
                        title="在系统默认浏览器中打开"
                        onClick={() =>
                          void api.openPathInSystem(`${project.root}/${selectedFile.path}`)
                        }
                      >
                        <IconGlobe size={12} /> 在浏览器中打开
                      </button>
                    )}
                    <button
                      className="btn btn-sm btn-outline shrink-0"
                      onClick={() => void api.revealPath(`${project.root}/${selectedFile.path}`)}
                    >
                      在系统中查看
                    </button>
                  </div>
                  {selectedFile.kind === 'image' && selectedFile.dataUrl ? (
                    <div
                      className="flex h-[calc(100vh-250px)] items-center justify-center rounded-[var(--r-md)]"
                      style={{ background: 'var(--surface-sunken)' }}
                    >
                      <img
                        src={selectedFile.dataUrl}
                        alt={selectedFile.path}
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                  ) : selectedFile.kind === 'pdf' && selectedFile.dataUrl ? (
                    <PdfPreview
                      dataUrl={selectedFile.dataUrl}
                      onOpenSystem={() =>
                        void api.revealPath(`${project.root}/${selectedFile.path}`)
                      }
                    />
                  ) : selectedFile.kind === 'html' ? (
                    <webview
                      src={toFileUrl(selectedFile.path)}
                      className="h-[calc(100vh-250px)] w-full rounded-[var(--r-md)]"
                      style={{ border: '1px solid var(--border)', background: '#fff' }}
                    />
                  ) : selectedFile.kind === 'binary' ? (
                    <div
                      className="flex h-[calc(100vh-250px)] flex-col items-center justify-center gap-3 text-center"
                      style={{ color: 'var(--text-hint)' }}
                    >
                      <IconFile size={28} />
                      <div className="text-[12px]">
                        该文件暂不支持内置预览
                        {selectedFile.size !== undefined
                          ? `（${formatSize(selectedFile.size)}）`
                          : ''}
                      </div>
                      <button
                        className="btn btn-sm btn-outline"
                        onClick={() => void api.revealPath(`${project.root}/${selectedFile.path}`)}
                      >
                        在系统中查看
                      </button>
                    </div>
                  ) : (
                    <pre
                      className="whitespace-pre-wrap font-mono text-[12px] leading-[1.65]"
                      style={{ color: 'var(--text-body)' }}
                    >
                      {selectedFile.content}
                    </pre>
                  )}
                </>
              ) : (
                <div
                  className="flex h-full flex-col items-center justify-center gap-1 text-[12px]"
                  style={{ color: 'var(--text-hint)' }}
                >
                  <IconFolder size={22} />
                  从左侧选择一个文件预览
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </Page>
  )
}

// ---------------------------------------------------------------- 任务

const TODO_STATUS: { id: TaskItem['status']; label: string; cls: string }[] = [
  { id: 'pending', label: '待办', cls: '' },
  { id: 'running', label: '进行中', cls: 'badge-accent' },
  { id: 'done', label: '完成', cls: 'badge-success' },
  { id: 'failed', label: '失败', cls: 'badge-danger' },
  { id: 'skipped', label: '跳过', cls: '' }
]

/** 人机共用待办看板：AI 经 todoWrite 写入，用户在此查看/勾选 */
export function TasksView(): React.JSX.Element {
  const todos = useStore((s) => s.todos)
  const activeProjectId = useStore((s) => s.activeProjectId)
  const hasProject = Boolean(activeProjectId)
  const refresh = (): void => {
    void api
      .listTodos()
      .then((t) => useStore.setState({ todos: t }))
      .catch(() => undefined)
  }
  useEffect(() => {
    if (hasProject) refresh()
  }, [hasProject, activeProjectId])
  const [newTitle, setNewTitle] = useState('')

  if (!hasProject)
    return (
      <Page title="任务看板" subtitle="AI 会通过 todoWrite 把进度同步到这里">
        <Empty
          icon={<IconCheck size={18} />}
          title="先打开一个项目"
          hint="任务看板按项目保存。打开工作区里的项目后，这里会显示 AI 的待办、执行中与失败任务。"
          action={
            <button
              className="btn btn-primary btn-sm"
              onClick={() => useStore.getState().setView('projects')}
            >
              去工作区
            </button>
          }
        />
      </Page>
    )

  const doneCount = todos.filter((t) => t.status === 'done').length

  return (
    <Page
      title="任务看板"
      subtitle={`${doneCount} / ${todos.length} 已完成 · AI 会通过 todoWrite 自动同步`}
      actions={
        <>
          <button
            className="btn btn-sm btn-outline"
            disabled={doneCount === 0}
            onClick={() => {
              if (window.confirm('清理所有已完成任务？'))
                void api.clearDoneTodos().then(refresh).catch(() => undefined)
            }}
          >
            清理已完成
          </button>
          <button className="btn btn-sm btn-ghost btn-icon" title="刷新" onClick={refresh}>
            <IconRefresh size={13} />
          </button>
        </>
      }
    >
      <div className="mb-4 grid w-full grid-cols-2 gap-2.5 md:grid-cols-4">
        <Stat label="待办" value={todos.filter((t) => t.status === 'pending').length} />
        <Stat label="进行中" value={todos.filter((t) => t.status === 'running').length} />
        <Stat label="已完成" value={doneCount} />
        <Stat label="失败" value={todos.filter((t) => t.status === 'failed').length} />
      </div>

      <div className="mb-4 flex max-w-[560px] gap-2">
        <input
          className="field flex-1"
          placeholder="添加待办，回车确认（AI 也会用 todoWrite 同步进度）"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter' && newTitle.trim()) {
              void api
                .addTodo(newTitle.trim())
                .then((t) => {
                  useStore.setState({ todos: t })
                  setNewTitle('')
                })
                .catch(() => undefined)
            }
          }}
        />
        <button
          className="btn btn-primary shrink-0"
          disabled={!newTitle.trim()}
          onClick={() => {
            if (!newTitle.trim()) return
            void api
              .addTodo(newTitle.trim())
              .then((t) => {
                useStore.setState({ todos: t })
                setNewTitle('')
              })
              .catch(() => undefined)
          }}
        >
          <IconPlus size={13} /> 添加
        </button>
      </div>

      {todos.length === 0 ? (
        <Empty title="看板为空" hint="让 AI 执行多步任务时，它会用 todoWrite 把进度同步到这里" />
      ) : (
        <div className="space-y-1.5">
          {todos.map((t) => {
            const st = TODO_STATUS.find((x) => x.id === t.status)
            return (
              <div key={t.id} className="card flex items-center gap-3 px-3.5 py-2.5">
                <span className={`badge ${st?.cls ?? ''}`}>{st?.label ?? t.status}</span>
                <span
                  className={`min-w-0 flex-1 truncate text-[12.5px] ${t.status === 'done' ? 'line-through opacity-50' : ''}`}
                >
                  {t.title}
                </span>
                <select
                  className="cursor-pointer rounded-[var(--r-sm)] border-0 bg-transparent text-[11px] outline-none"
                  style={{ color: 'var(--text-dim)' }}
                  value={t.status}
                  onChange={(e) =>
                    void api
                      .setTodoStatus(t.id, e.target.value as TaskItem['status'])
                      .then(refresh)
                      .catch(() => undefined)
                  }
                >
                  {TODO_STATUS.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
            )
          })}
        </div>
      )}
    </Page>
  )
}

/** 服务端权威 token 消耗统计（SSE accumulated_token_usage 差值，按平台累计持久化） */
function TokenStatsRow(): React.JSX.Element {
  const [stats, setStats] = useState<Record<string, number>>({})
  useEffect(() => {
    void api
      .getTokenStats()
      .then(setStats)
      .catch(() => undefined)
  }, [])
  const total = Object.values(stats).reduce((a, b) => a + b, 0)
  const detail = Object.entries(stats)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `${k} ${v.toLocaleString()}`)
    .join(' · ')
  return (
    <div className="mb-3 ml-[44px] text-[12px]" style={{ color: 'var(--text-hint)' }}>
      累计消耗
      <span className="ml-1.5 tabular-nums" style={{ color: 'var(--text-body)' }}>
        {total > 0 ? `≈ ${Math.round(total / 1000)}k tokens` : '—'}
      </span>
      {detail && <span className="ml-2">{detail}</span>}
      <span className="ml-2">（服务端权威值，零 API 费用）</span>
    </div>
  )
}

// ---------------------------------------------------------------- 插件

export function PluginsView(): React.JSX.Element {
  const installedPlugins = useStore((s) => s.installedPlugins)
  const marketResults = useStore((s) => s.marketResults)
  const marketWarning = useStore((s) => s.marketWarning)
  const builtinPlugins = useStore((s) => s.builtinPlugins)
  const [tab, setTab] = useState<'installed' | 'builtin' | 'market'>('installed')
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [installingId, setInstallingId] = useState('')
  const [coverage, setCoverage] = useState<{
    total: number
    implemented: string[]
    missing: string[]
  } | null>(null)
  const refresh = (): void => {
    void api
      .listInstalledPlugins()
      .then((p) => useStore.setState({ installedPlugins: p }))
      .catch(() => undefined)
    void api
      .listBuiltinPlugins()
      .then((p) => useStore.setState({ builtinPlugins: p }))
      .catch(() => undefined)
    void api.dshCoverage().then(setCoverage).catch(() => undefined)
  }
  useEffect(refresh, [])

  const search = (): void => {
    if (!query.trim()) return
    setSearching(true)
    void api
      .searchMarket(query)
      .then((r) => useStore.setState({ marketResults: r.items, marketWarning: r.warning ?? '' }))
      .catch((e) =>
        useStore.setState({
          marketWarning: `市场搜索失败：${e instanceof Error ? e.message : String(e)}`
        })
      )
      .finally(() => setSearching(false))
  }
  const installMarket = (m: MarketPlugin): void => {
    if (installingId) return
    setInstallingId(`${m.source}:${m.id}`)
    void api
      .installPlugin(`${m.source}:${m.id}`)
      .then((list) => {
        useStore.setState({
          installedPlugins: list,
          // 市场列表里的卡片也要变成「已安装」，否则再点会报“已安装”
          marketResults: useStore
            .getState()
            .marketResults.map((x) => (x.id === m.id ? { ...x, installed: true } : x))
        })
        useStore.getState().notice('插件已安装并加载生效')
        refresh()
      })
      .catch((e) =>
        useStore
          .getState()
          .notice(`安装失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      )
      .finally(() => setInstallingId(''))
  }
  const installBuiltin = (id: string): void => {
    if (installingId) return
    setInstallingId(`builtin:${id}`)
    void api
      .installPlugin(`builtin:${id}`)
      .then((list) => {
        useStore.setState({
          installedPlugins: list,
          builtinPlugins: useStore
            .getState()
            .builtinPlugins.map((x) => (x.id === id ? { ...x, installed: true } : x))
        })
        useStore.getState().notice('插件已安装并加载生效')
        refresh()
      })
      .catch((e) =>
        useStore
          .getState()
          .notice(`安装失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      )
      .finally(() => setInstallingId(''))
  }
  const toggle = (p: InstalledPlugin): void => {
    void api
      .togglePlugin(p.id, !p.enabled)
      .then((list) => useStore.setState({ installedPlugins: list }))
      .catch((e) =>
        useStore.getState().notice(`切换失败：${e instanceof Error ? e.message : String(e)}`, 'warn')
      )
  }
  const uninstall = (p: InstalledPlugin): void => {
    if (!window.confirm(`卸载插件「${p.name}」？`)) return
    void api
      .uninstallPlugin(p.id)
      .then((list) => {
        useStore.setState({
          installedPlugins: list,
          marketResults: useStore
            .getState()
            .marketResults.map((x) => (x.id === p.id ? { ...x, installed: false } : x)),
          builtinPlugins: useStore
            .getState()
            .builtinPlugins.map((x) => (x.id === p.id ? { ...x, installed: false } : x))
        })
        refresh()
      })
      .catch((e) =>
        useStore.getState().notice(`卸载失败：${e instanceof Error ? e.message : String(e)}`, 'warn')
      )
  }
  const tabBtn = (id: typeof tab, label: string, count: number): React.JSX.Element => (
    <button
      key={id}
      className="rounded-[var(--r-sm)] px-3 py-1.5 text-[12px] font-medium transition-colors duration-[110ms]"
      style={{
        background: tab === id ? 'var(--surface)' : 'transparent',
        color: tab === id ? 'var(--text)' : 'var(--text-dim)',
        boxShadow: tab === id ? 'var(--shadow)' : 'none'
      }}
      onClick={() => setTab(id)}
    >
      {label} <span className="tabular-nums">{count}</span>
    </button>
  )

  return (
    <Page
      title="插件与扩展"
      subtitle={
        coverage
          ? `DSH 兼容 ${coverage.total - coverage.missing.length} / ${coverage.total} · 安装后立即加载生效`
          : '技能、网页脚本与 DSH 服务'
      }
      actions={
        <button className="btn btn-sm btn-ghost btn-icon" title="刷新" onClick={refresh}>
          <IconRefresh size={13} />
        </button>
      }
    >
      <div
        className="mb-4 flex w-fit items-center gap-1 rounded-[var(--r-md)] p-1"
        style={{ background: 'var(--surface-sunken)' }}
      >
        {tabBtn('installed', '已安装', installedPlugins.length)}
        {tabBtn('builtin', '内置精选', builtinPlugins.length)}
        {tabBtn('market', '在线市场', marketResults.length)}
      </div>

      {tab === 'installed' &&
        (installedPlugins.length === 0 ? (
          <Empty
            title="还没有安装插件"
            hint="内置精选提供官方最小可用件，在线市场可以从 GitHub / Gitee 安装社区插件。"
            action={
              <button className="btn btn-primary btn-sm" onClick={() => setTab('builtin')}>
                去看看内置精选
              </button>
            }
          />
        ) : (
          <div className="space-y-2">
            {installedPlugins.map((p) => (
              <div key={p.id} className="card flex items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-[12.5px] font-medium">{p.name}</span>
                    <span className="badge">v{p.version}</span>
                    <span className={`badge ${p.enabled ? 'badge-success' : ''}`}>
                      {p.enabled ? '已启用' : '已停用'}
                    </span>
                    {p.provides?.length ? (
                      <span className="badge">{p.provides.join(' / ')}</span>
                    ) : null}
                  </div>
                  <div
                    className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed"
                    style={{ color: 'var(--text-dim)' }}
                  >
                    {p.description}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button className="btn btn-sm btn-outline" onClick={() => toggle(p)}>
                    {p.enabled ? '停用' : '启用'}
                  </button>
                  <button className="btn btn-sm btn-danger" onClick={() => uninstall(p)}>
                    卸载
                  </button>
                </div>
              </div>
            ))}
          </div>
        ))}

      {tab === 'builtin' &&
        (builtinPlugins.length === 0 ? (
          <Empty title="内置精选均已安装" hint="可以到在线市场继续搜索社区插件。" />
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {builtinPlugins.map((m) => (
              <div key={m.id} className="card flex flex-col p-4">
                <div className="mb-1 flex items-center gap-2">
                  <span className="truncate text-[12.5px] font-medium">{m.name}</span>
                  <span className="badge">v{m.version}</span>
                  <span className="badge badge-accent">官方</span>
                </div>
                <div
                  className="mb-3 line-clamp-2 text-[11.5px] leading-relaxed"
                  style={{ color: 'var(--text-dim)' }}
                >
                  {m.description}
                </div>
                <div className="mt-auto">
                  {m.installed ? (
                    <span className="badge badge-success">已安装</span>
                  ) : (
                    <button className="btn btn-sm btn-primary" onClick={() => installBuiltin(m.id)}>
                      一键安装
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        ))}

      {tab === 'market' && (
        <>
          <div className="mb-4 flex gap-2">
            <div className="relative flex-1 md:max-w-[420px]">
              <span
                className="absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--text-hint)' }}
              >
                <IconSearch size={13} />
              </span>
              <input
                className="field h-9 pl-8"
                placeholder="搜索市场（GitHub / Gitee），回车搜索"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Enter') search()
                }}
              />
            </div>
            <button
              className="btn btn-primary shrink-0"
              disabled={!query.trim() || searching}
              onClick={search}
            >
              {searching ? '搜索中…' : '搜索'}
            </button>
          </div>
          {marketWarning && (
            <div
              className="mb-4 rounded-[var(--r-lg)] px-3.5 py-2.5 text-[12px] leading-relaxed"
              style={{
                background: 'var(--danger-soft)',
                color: 'var(--danger)',
                border: '1px solid color-mix(in srgb, var(--danger) 30%, transparent)'
              }}
            >
              {marketWarning}
            </div>
          )}
          {marketResults.length === 0 ? (
            <Empty
              title={searching ? '搜索中…' : '搜索在线插件市场'}
              hint="输入关键词后回车，从 GitHub 与 Gitee 检索（走系统代理）。"
            />
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {marketResults.map((m) => (
                <div key={m.repoUrl} className="card flex flex-col p-4">
                  <div className="mb-1 flex items-center gap-2">
                    <span className="truncate text-[12.5px] font-medium">{m.name}</span>
                    <span className="badge">
                      {m.source} · ★{m.stars ?? 0}
                    </span>
                  </div>
                  <div
                    className="mb-3 line-clamp-2 text-[11.5px] leading-relaxed"
                    style={{ color: 'var(--text-dim)' }}
                  >
                    {m.description}
                  </div>
                  <div className="mt-auto">
                    {m.installed ? (
                      <span className="badge badge-success">已安装</span>
                    ) : (
                      <button className="btn btn-sm btn-primary" onClick={() => installMarket(m)}>
                        安装
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </Page>
  )
}

// ---------------------------------------------------------------- 记忆

export function MemoryView(): React.JSX.Element {
  const memoryList = useStore((s) => s.memoryList)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [query, setQuery] = useState('')
  const refresh = (): void => {
    void api
      .listMemory()
      .then((m) => useStore.setState({ memoryList: m }))
      .catch(() => undefined)
  }
  // 记忆只在 boot/切项目时全量拉取：直接进入本页时必须自己加载一次
  useEffect(() => {
    refresh()
  }, [])
  const add = (): void => {
    if (!title || !content) return
    void api
      .addMemory(title, content, [])
      .then(() => {
        setTitle('')
        setContent('')
        refresh()
      })
      .catch((e) => {
        useStore
          .getState()
          .notice(`保存失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      })
  }
  const filtered = memoryList.filter(
    (m) =>
      !query.trim() || `${m.title} ${m.content}`.toLowerCase().includes(query.trim().toLowerCase())
  )
  const sourceLabel: Record<string, string> = { ai: 'AI 保存', manual: '手动', marker: '正文标记' }

  return (
    <Page
      title="用户记忆"
      subtitle={`${memoryList.length} 条 · 跨会话生效，AI 通过 remember 工具写入`}
      actions={
        <button className="btn btn-sm btn-ghost btn-icon" title="刷新" onClick={refresh}>
          <IconRefresh size={13} />
        </button>
      }
    >
      <div className="card mb-5 p-4">
        <div className="mb-3 flex flex-wrap items-baseline gap-2">
          <span className="text-[13px] font-semibold">新增记忆</span>
          <span className="text-[11.5px]" style={{ color: 'var(--text-hint)' }}>
            标题用于检索；内容会注入系统提示词，建议写清偏好与约定
          </span>
        </div>
        <div className="flex flex-col gap-2 md:flex-row">
          <input
            className="field md:w-56"
            placeholder="标题（如：提交信息用中文）"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <input
            className="field"
            placeholder="内容"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') add()
            }}
          />
          <button className="btn btn-primary shrink-0" disabled={!title || !content} onClick={add}>
            <IconPlus size={13} /> 新增
          </button>
        </div>
      </div>

      <div className="mb-3 flex items-center gap-2">
        <div className="relative max-w-[360px] flex-1">
          <span
            className="absolute left-2.5 top-1/2 -translate-y-1/2"
            style={{ color: 'var(--text-hint)' }}
          >
            <IconSearch size={13} />
          </span>
          <input
            className="field h-9 pl-8"
            placeholder="搜索记忆…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <span className="ml-auto text-[11.5px]" style={{ color: 'var(--text-hint)' }}>
          {filtered.length} 条
        </span>
      </div>

      {filtered.length === 0 ? (
        <Empty
          title={memoryList.length === 0 ? '还没有记忆' : '没有匹配的记忆'}
          hint={
            memoryList.length === 0
              ? '在对话里让 AI「记住」关键结论，或用上方表单手动添加；后续会话会自动参考。'
              : '换个关键词试试。'
          }
        />
      ) : (
        <div className="space-y-1.5">
          {filtered.map((m) => (
            <div key={m.id} className="card group flex items-start gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[12.5px] font-medium">{m.title}</span>
                  {m.tags.map((t) => (
                    <span key={t} className="badge">
                      {t}
                    </span>
                  ))}
                  <span className="badge">{sourceLabel[m.source] ?? m.source}</span>
                </div>
                <div
                  className="mt-1 text-[12px] leading-relaxed"
                  style={{ color: 'var(--text-dim)' }}
                >
                  {m.content}
                </div>
                <div className="mt-1 text-[10.5px]" style={{ color: 'var(--text-hint)' }}>
                  {new Date(m.updatedAt).toLocaleString('zh-CN')}
                </div>
              </div>
              <button
                className="btn btn-ghost btn-icon btn-sm shrink-0"
                title="删除"
                style={{ color: 'var(--danger)' }}
                onClick={() => {
                  if (!window.confirm(`删除记忆「${m.title}」？`)) return
                  void api.deleteMemory(m.id).then(refresh).catch(() => undefined)
                }}
              >
                <IconTrash size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </Page>
  )
}

// ---------------------------------------------------------------- 知识库

export function KnowledgeView(): React.JSX.Element {
  const kbs = useStore((s) => s.kbs)
  const [query, setQuery] = useState('')
  const [kbId, setKbId] = useState('')
  const [hits, setHits] = useState<{ path: string; score: number; snippet: string }[]>([])
  const searchSeq = useRef(0)
  const refresh = (): void => {
    void api
      .listKnowledgeBases()
      .then((k) => useStore.setState({ kbs: k }))
      .catch(() => undefined)
  }
  useEffect(refresh, [])

  const search = (): void => {
    if (!kbId) return
    const seq = ++searchSeq.current
    void api
      .searchKnowledge(kbId, query)
      .then((next) => {
        // 切库后旧库的检索结果不能写进新库
        if (seq === searchSeq.current) setHits(next)
      })
      .catch((e) =>
        useStore.getState().notice(`检索失败：${e instanceof Error ? e.message : String(e)}`, 'warn')
      )
  }
  const removeKb = (id: string, name: string): void => {
    if (!window.confirm(`移除知识库「${name}」？不会删除磁盘上的文件。`)) return
    void api
      .removeKnowledgeBase(id)
      .then(() => {
        if (kbId === id) {
          setKbId('')
          setHits([])
        }
        refresh()
      })
      .catch((e) =>
        useStore.getState().notice(`移除失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      )
  }

  return (
    <Page
      title="本地知识库"
      subtitle={`${kbs.length} 个库 · 挂载目录后 AI 可用 kbSearch 工具检索`}
      actions={
        <>
          <button
            className="btn btn-sm btn-primary"
            onClick={() => {
              void api.pickDirectory().then((dir) => {
                if (!dir) return
                const name = dir.split(/[\\/]/).pop() ?? '知识库'
                void api.addKnowledgeBase(name, dir).then(refresh)
              })
            }}
          >
            <IconPlus size={12} /> 挂载目录
          </button>
          <button className="btn btn-sm btn-ghost btn-icon" title="刷新" onClick={refresh}>
            <IconRefresh size={13} />
          </button>
        </>
      }
    >
      <SectionTitle count={kbs.length}>已挂载</SectionTitle>
      {kbs.length === 0 ? (
        <Empty
          title="还没有挂载知识库"
          hint="挂载一个本地文档目录（md / txt / json / html 等），AI 就能按关键词检索其中的内容。"
          action={
            <button
              className="btn btn-primary btn-sm"
              onClick={() => {
                void api.pickDirectory().then((dir) => {
                  if (!dir) return
                  const name = dir.split(/[\\/]/).pop() ?? '知识库'
                  void api.addKnowledgeBase(name, dir).then(refresh)
                })
              }}
            >
              <IconPlus size={12} /> 挂载目录
            </button>
          }
        />
      ) : (
        <div className="mb-6 space-y-1.5">
          {kbs.map((k) => (
            <div key={k.id} className="card group flex items-center gap-3 px-4 py-2.5">
              <span
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--r-sm)]"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <IconFolder size={14} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[12.5px] font-medium">{k.name}</span>
                  <span className="badge">{k.fileCount} 文档</span>
                </div>
                <div className="truncate text-[10.5px]" style={{ color: 'var(--text-hint)' }}>
                  {k.root}
                </div>
              </div>
              <button
                className="btn btn-ghost btn-icon btn-sm shrink-0"
                title="移除知识库"
                style={{ color: 'var(--danger)' }}
                onClick={() => removeKb(k.id, k.name)}
              >
                <IconTrash size={13} />
              </button>
            </div>
          ))}
        </div>
      )}

      {kbs.length > 0 && (
        <>
          <SectionTitle>检索</SectionTitle>
          <div className="card mb-4 p-4">
            <div className="flex flex-col gap-2 md:flex-row">
              <select
                className="field md:w-56 cursor-pointer"
                value={kbId}
                onChange={(e) => {
                  setKbId(e.target.value)
                  setHits([])
                }}
              >
                <option value="">选择知识库…</option>
                {kbs.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.name}（{k.fileCount} 文档）
                  </option>
                ))}
              </select>
              <input
                className="field"
                placeholder="查询内容，回车检索"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Enter') search()
                }}
              />
              <button
                className="btn btn-primary shrink-0"
                disabled={!kbId || !query.trim()}
                onClick={search}
              >
                搜索
              </button>
            </div>
          </div>

          {hits.length === 0 ? (
            <Empty
              title="输入查询内容开始检索"
              hint="检索结果会附带文件路径与相关度，方便定位原文。"
            />
          ) : (
            <div className="space-y-1.5">
              {hits.map((h, i) => (
                <div key={`${h.path}:${i}`} className="card px-4 py-3">
                  <div className="mb-1.5 flex items-center gap-2">
                    <span
                      className="truncate font-mono text-[11px]"
                      style={{ color: 'var(--text-hint)' }}
                    >
                      {h.path}
                    </span>
                    <span className="badge badge-accent ml-auto shrink-0">相关度 {h.score}</span>
                  </div>
                  <div
                    className="text-[12px] leading-relaxed"
                    style={{ color: 'var(--text-body)' }}
                  >
                    {h.snippet}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </Page>
  )
}

// ---------------------------------------------------------------- 审计

export function AuditView(): React.JSX.Element {
  const audits = useStore((s) => s.audits)
  const [kind, setKind] = useState('all')
  const refresh = (): void =>
    void api.listAudit(undefined, 200).then((a) => useStore.setState({ audits: a }))
  useEffect(refresh, [])
  const KIND_LABELS: Record<string, string> = {
    'file-write': '文件写入',
    'file-delete': '删除',
    command: '命令',
    tool: '工具'
  }
  const filtered = kind === 'all' ? audits : audits.filter((a) => a.kind === kind)

  return (
    <Page
      title="执行审计"
      subtitle={`${audits.length} 条记录 · 文件改动可单步回滚`}
      actions={
        <button className="btn btn-sm btn-ghost btn-icon" title="刷新" onClick={refresh}>
          <IconRefresh size={13} />
        </button>
      }
    >
      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        {['all', 'file-write', 'file-delete', 'command', 'tool'].map((k) => (
          <button
            key={k}
            className="rounded-[var(--r-sm)] px-2.5 py-1 text-[11.5px] transition-colors duration-[110ms]"
            style={{
              background: kind === k ? 'var(--accent-soft)' : 'var(--surface-sunken)',
              color: kind === k ? 'var(--accent)' : 'var(--text-dim)'
            }}
            onClick={() => setKind(k)}
          >
            {k === 'all' ? '全部' : (KIND_LABELS[k] ?? k)}
          </button>
        ))}
        <span className="ml-auto text-[11.5px]" style={{ color: 'var(--text-hint)' }}>
          {filtered.length} 条
        </span>
      </div>

      {filtered.length === 0 ? (
        <Empty
          title={audits.length === 0 ? '暂无审计记录' : '该类型暂无记录'}
          hint="AI 执行文件写入、删除和命令后会在这里留痕，带备份的文件操作可以回滚。"
        />
      ) : (
        <div className="space-y-1">
          {filtered.map((a) => (
            <div
              key={a.id}
              className="flex items-center gap-3 rounded-[var(--r-md)] px-3 py-2 transition-colors duration-[130ms] hover:bg-[var(--bg-hover)]"
            >
              <span className="badge shrink-0">{KIND_LABELS[a.kind] ?? a.kind}</span>
              <span className="min-w-0 flex-1 truncate text-[12.5px]">{a.summary}</span>
              <span
                className="shrink-0 text-[11px] tabular-nums"
                style={{ color: 'var(--text-hint)' }}
              >
                {new Date(a.ts).toLocaleString('zh-CN', {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit'
                })}
              </span>
              {a.reverted ? (
                <span className="badge shrink-0" style={{ color: 'var(--warning)' }}>
                  已回滚
                </span>
              ) : a.backupPath ? (
                <button
                  className="btn btn-sm btn-outline shrink-0"
                  onClick={() => {
                    if (!window.confirm('用备份覆盖当前文件？当前未保存的改动会丢失。')) return
                    void api
                      .revertAudit(a.id)
                      .then((ok) => {
                        useStore
                          .getState()
                          .notice(ok ? '已回滚到备份版本' : '回滚失败：备份文件可能已被删除', ok ? 'info' : 'warn')
                        refresh()
                      })
                      .catch((e) =>
                        useStore
                          .getState()
                          .notice(`回滚失败：${e instanceof Error ? e.message : String(e)}`, 'error')
                      )
                  }}
                >
                  回滚
                </button>
              ) : (
                <span className="w-[46px] shrink-0" />
              )}
            </div>
          ))}
        </div>
      )}
    </Page>
  )
}

// ---------------------------------------------------------------- 技能 / 子代理 / MCP / 快捷指令

export function AgentsView(): React.JSX.Element {
  const project = useActiveProject()
  const projectId = project?.id
  const [agents, setAgents] = useState<AgentMeta[]>([])
  const refresh = (): void => void api.listAgents().then(setAgents)
  useEffect(() => {
    void api.listAgents().then(setAgents)
  }, [projectId])
  const dir = project ? `${project.root}/.lidow/agents` : ''

  return (
    <Page
      title="子代理"
      subtitle={`${agents.length} 个 · 放在项目 .lidow/agents 或用户 ~/.lidow/agents`}
      actions={
        <>
          {dir && (
            <button className="btn btn-outline btn-sm" onClick={() => void api.revealPath(dir)}>
              <IconFolder size={12} /> 打开目录
            </button>
          )}
          <button className="btn btn-sm btn-ghost btn-icon" title="刷新" onClick={refresh}>
            <IconRefresh size={13} />
          </button>
        </>
      }
    >
      {agents.length === 0 ? (
        <Empty
          icon={<IconHand size={18} />}
          title="还没有子代理"
          hint="在 .lidow/agents 或 ~/.lidow/agents 放一个 Markdown（name + description + 人设正文），AI 就能用 runAgent 派它独立完成子任务。"
          action={
            dir ? (
              <button className="btn btn-primary btn-sm" onClick={() => void api.revealPath(dir)}>
                打开代理目录
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-1.5">
          {agents.map((a) => (
            <div key={a.path} className="card flex items-start gap-3 px-4 py-3">
              <span
                className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--r-sm)]"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <IconHand size={14} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[12.5px] font-medium">{a.name}</span>
                  <span className="badge">{a.scope === 'project' ? '项目' : '用户'}</span>
                </div>
                <div
                  className="mt-0.5 text-[11.5px] leading-relaxed"
                  style={{ color: 'var(--text-dim)' }}
                >
                  {a.description || '（无描述）'}
                </div>
                <div
                  className="mt-1 truncate font-mono text-[10.5px]"
                  style={{ color: 'var(--text-hint)' }}
                >
                  {a.path}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </Page>
  )
}

export function McpView(): React.JSX.Element {
  const servers = useStore((s) => s.mcpServers)
  const tools = useStore((s) => s.mcpTools)
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio')
  const [name, setName] = useState('')
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState('')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const refresh = (): void => {
    void api.listMcpServers().then((s) => useStore.setState({ mcpServers: s }))
    void api.listMcpTools().then((t) => useStore.setState({ mcpTools: t }))
  }
  useEffect(refresh, [])

  const valid =
    Boolean(name.trim()) && (transport === 'stdio' ? Boolean(command.trim()) : Boolean(url.trim()))
  const add = (): void => {
    if (!valid || busy) return
    const cfg = {
      name: name.trim(),
      command: transport === 'stdio' ? command.trim() : '',
      args:
        transport === 'stdio'
          ? args
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean)
          : [],
      url: transport === 'http' ? url.trim() : undefined,
      enabled: true
    }
    setBusy(true)
    void api
      .addMcpServer(cfg)
      .then(async () => {
        const list = await api.listMcpTools()
        useStore.setState({ mcpTools: list })
        const count = list.filter((t) => t.server === cfg.name).length
        useStore
          .getState()
          .notice(
            count > 0
              ? `MCP 服务 ${cfg.name} 已连接（${count} 个工具）`
              : `MCP 服务 ${cfg.name} 已保存，但未获取到工具（请检查命令或 URL）`,
            count > 0 ? 'info' : 'warn'
          )
        setName('')
        setCommand('')
        setArgs('')
        setUrl('')
        refresh()
      })
      .catch((e) =>
        useStore
          .getState()
          .notice(`MCP 添加失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      )
      .finally(() => setBusy(false))
  }
  const remove = (n: string): void => {
    if (!window.confirm(`移除 MCP 服务「${n}」？`)) return
    void api.removeMcpServer(n).then(refresh)
  }

  return (
    <Page
      title="MCP 连接器"
      subtitle={`${servers.length} 个服务 · ${tools.length} 个可用工具`}
      actions={
        <button className="btn btn-sm btn-ghost btn-icon" title="刷新" onClick={refresh}>
          <IconRefresh size={13} />
        </button>
      }
    >
      <div className="card mb-5 p-4">
        <div className="mb-3 flex flex-wrap items-baseline gap-2">
          <span className="text-[13px] font-semibold">添加 MCP 服务器</span>
          <span className="text-[11.5px]" style={{ color: 'var(--text-hint)' }}>
            支持 stdio（command + args）与 HTTP（Streamable HTTP URL）
          </span>
        </div>
        <div className="flex flex-col gap-2 md:flex-row">
          <select
            className="field md:w-28 cursor-pointer"
            value={transport}
            onChange={(e) => setTransport(e.target.value as 'stdio' | 'http')}
          >
            <option value="stdio">stdio</option>
            <option value="http">HTTP</option>
          </select>
          <input
            className="field md:w-40"
            placeholder="名称（如 filesystem）"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {transport === 'stdio' ? (
            <>
              <input
                className="field"
                placeholder="command（如 npx）"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
              />
              <input
                className="field md:w-56"
                placeholder="args，逗号分隔"
                value={args}
                onChange={(e) => setArgs(e.target.value)}
              />
            </>
          ) : (
            <input
              className="field flex-1"
              placeholder="https://example.com/mcp"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          )}
          <button className="btn btn-primary shrink-0" disabled={!valid || busy} onClick={add}>
            {busy ? '连接中…' : '添加并连接'}
          </button>
        </div>
      </div>

      {servers.length === 0 ? (
        <Empty
          icon={<IconGlobe size={18} />}
          title="还没有 MCP 服务器"
          hint="MCP 能把外部工具（文件系统、数据库、浏览器等）接入 AI。添加后这里会显示连接状态与可用工具。"
        />
      ) : (
        <div className="space-y-2">
          {servers.map((s) => {
            const count = tools.filter((t) => t.server === s.name).length
            return (
              <div key={s.name} className="card flex items-center gap-3 px-4 py-3">
                <span
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--r-sm)]"
                  style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                >
                  <IconGlobe size={14} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[12.5px] font-medium">{s.name}</span>
                    <span className={`badge ${s.enabled ? 'badge-success' : ''}`}>
                      {s.enabled ? '已启用' : '已停用'}
                    </span>
                    <span className="badge">{count} 个工具</span>
                  </div>
                  <div
                    className="truncate font-mono text-[10.5px]"
                    style={{ color: 'var(--text-hint)' }}
                  >
                    {s.url ? s.url : `${s.command} ${s.args?.join(' ') ?? ''}`}
                  </div>
                </div>
                <button className="btn btn-sm btn-danger shrink-0" onClick={() => remove(s.name)}>
                  移除
                </button>
              </div>
            )
          })}
        </div>
      )}

      {tools.length > 0 && (
        <div className="mt-5">
          <SectionTitle count={tools.length}>可用工具</SectionTitle>
          <div className="flex flex-wrap gap-1.5">
            {tools.map((t) => (
              <span key={`${t.server}/${t.name}`} className="badge" title={t.description}>
                {t.server}/{t.name}
              </span>
            ))}
          </div>
        </div>
      )}
    </Page>
  )
}

export function QuickCommandsView(): React.JSX.Element {
  const quickCmds = useStore((s) => s.quickCmds)
  const [editingId, setEditingId] = useState('')
  const [name, setName] = useState('')
  const [trigger, setTrigger] = useState('')
  const [template, setTemplate] = useState('')
  const refresh = (): void =>
    void api.listQuickCommands().then((c) => useStore.setState({ quickCmds: c }))
  useEffect(refresh, [])
  const reset = (): void => {
    setEditingId('')
    setName('')
    setTrigger('')
    setTemplate('')
  }
  const startEdit = (q: QuickCommand): void => {
    setEditingId(q.id)
    setName(q.name)
    setTrigger(q.trigger)
    setTemplate(q.template)
    document.getElementById('quick-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  const save = (): void => {
    const t = trigger.trim().replace(/^\//, '').replace(/\s+/g, '-')
    if (!name.trim() || !t || !template.trim()) return
    void api
      .saveQuickCommand({
        id: editingId,
        name: name.trim(),
        trigger: t,
        template,
        enabled: true
      })
      .then((list) => {
        useStore.setState({ quickCmds: list })
        reset()
        useStore.getState().notice(editingId ? '快捷指令已更新' : '快捷指令已保存')
      })
  }
  const remove = (id: string, n: string): void => {
    if (!window.confirm(`删除快捷指令「${n}」？`)) return
    void api.deleteQuickCommand(id).then((list) => {
      useStore.setState({ quickCmds: list })
      if (editingId === id) reset()
    })
  }

  return (
    <Page
      title="快捷指令"
      subtitle={`${quickCmds.length} 条 · 在对话框输入 /触发词 使用`}
      actions={
        <button className="btn btn-sm btn-ghost btn-icon" title="刷新" onClick={refresh}>
          <IconRefresh size={13} />
        </button>
      }
    >
      <div id="quick-form" className="card mb-5 scroll-mt-4 p-4">
        <div className="mb-3 flex flex-wrap items-baseline gap-2">
          <span className="text-[13px] font-semibold">{editingId ? '编辑指令' : '新增指令'}</span>
          <span className="text-[11.5px]" style={{ color: 'var(--text-hint)' }}>
            模板可用 {'{{input}}'} 作为占位，发送前替换成具体内容
          </span>
        </div>
        <div className="grid gap-2 md:grid-cols-2">
          <input
            className="field"
            placeholder="名称（如：写单元测试）"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            className="field"
            placeholder="触发词（不含 /，如 test）"
            value={trigger}
            onChange={(e) => setTrigger(e.target.value)}
          />
          <textarea
            className="field min-h-[76px] md:col-span-2"
            placeholder="提示词模板"
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
          />
        </div>
        <div className="mt-2 flex justify-end gap-2">
          {editingId && (
            <button className="btn btn-outline" onClick={reset}>
              取消编辑
            </button>
          )}
          <button
            className="btn btn-primary"
            disabled={!name.trim() || !trigger.trim() || !template.trim()}
            onClick={save}
          >
            <IconPlus size={13} /> {editingId ? '保存修改' : '保存指令'}
          </button>
        </div>
      </div>

      {quickCmds.length === 0 ? (
        <Empty
          icon={<IconSpark size={18} />}
          title="还没有快捷指令"
          hint="把常用提示词存成指令：输入 /触发词 就能快速填入输入框，适合重复性的任务模板。"
        />
      ) : (
        <div className="space-y-1.5">
          {quickCmds.map((q) => (
            <div key={q.id} className="card flex items-start gap-3 px-4 py-3">
              <span className="badge badge-accent shrink-0 font-mono">/{q.trigger}</span>
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-medium">{q.name}</div>
                <div
                  className="mt-0.5 line-clamp-2 text-[11.5px] leading-relaxed"
                  style={{ color: 'var(--text-dim)' }}
                >
                  {q.template}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button className="btn btn-sm btn-ghost" onClick={() => startEdit(q)}>
                  编辑
                </button>
                <button
                  className="btn btn-ghost btn-icon btn-sm"
                  title="删除"
                  style={{ color: 'var(--danger)' }}
                  onClick={() => remove(q.id, q.name)}
                >
                  <IconTrash size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Page>
  )
}

// ---------------------------------------------------------------- 设置

/** 设置分组卡片 */
function SettingGroup({
  id,
  title,
  desc,
  children
}: {
  id?: string
  title: string
  desc?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div id={id} className="card scroll-mt-4 p-4">
      <div className="mb-0.5 text-[13px] font-semibold">{title}</div>
      {desc && (
        <div className="mb-3.5 text-[11.5px] leading-relaxed" style={{ color: 'var(--text-hint)' }}>
          {desc}
        </div>
      )}
      <div className={desc ? '' : 'mt-3'}>{children}</div>
    </div>
  )
}

/** 开关行 */
function ToggleRow({
  label,
  desc,
  checked,
  onChange
}: {
  label: string
  desc?: string
  checked: boolean
  onChange: (v: boolean) => void
}): React.JSX.Element {
  return (
    <label className="flex cursor-pointer items-start gap-3 py-2">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        className="relative mt-[1px] h-[18px] w-[32px] shrink-0 rounded-full transition-colors duration-[150ms]"
        style={{ background: checked ? 'var(--accent)' : 'var(--border-strong)' }}
        onClick={() => onChange(!checked)}
      >
        <span
          className="absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white transition-transform duration-[150ms]"
          style={{
            left: 2,
            transform: checked ? 'translateX(14px)' : 'none',
            boxShadow: '0 1px 2px rgba(0,0,0,.2)'
          }}
        />
      </button>
      <span className="min-w-0">
        <span className="block text-[12.5px]">{label}</span>
        {desc && (
          <span
            className="mt-0.5 block text-[11.5px] leading-relaxed"
            style={{ color: 'var(--text-hint)' }}
          >
            {desc}
          </span>
        )}
      </span>
    </label>
  )
}

const THEMES: {
  id: AppSettings['theme']
  label: string
  bg: string
  panel: string
  accent: string
}[] = [
  { id: 'graphite', label: '石墨', bg: '#eceef2', panel: '#ffffff', accent: '#4f6bed' },
  { id: 'light', label: '浅色', bg: '#f7f8fa', panel: '#ffffff', accent: '#4f6bed' },
  { id: 'dark', label: '深色', bg: '#0f1115', panel: '#16191f', accent: '#4f6bed' },
  { id: 'midnight', label: '深空', bg: '#0b0f1a', panel: '#121828', accent: '#5b9cf8' }
]

const SETTINGS_SECTIONS = [
  { id: 'appearance', label: '外观' },
  { id: 'security', label: '安全' },
  { id: 'resilience', label: '对话韧性' },
  { id: 'platforms', label: '平台与账号' },
  { id: 'mcp', label: 'MCP 服务器' },
  { id: 'sync', label: '多端同步' },
  { id: 'about', label: '关于与更新' }
]

const SYNC_CHANNELS = [
  { id: 'feishu', label: '飞书', placeholder: '飞书群机器人 webhook URL' },
  { id: 'wecom', label: '企业微信', placeholder: '企业微信群机器人 webhook URL' },
  { id: 'dingtalk', label: '钉钉', placeholder: '钉钉群机器人 webhook URL' }
] as const

function AddPlatformDialog({
  projectId,
  onClose,
  onAdded
}: {
  projectId: string
  onClose: () => void
  onAdded: () => void
}): React.JSX.Element {
  const [name, setName] = useState('')
  const [home, setHome] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const [inputSel, setInputSel] = useState('')
  const [sendSel, setSendSel] = useState('')
  const [bubbleSel, setBubbleSel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const parse = (value: string): string[] =>
    value
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)

  const submit = async (): Promise<void> => {
    const n = name.trim()
    const h = home.trim()
    if (!n) {
      setError('请填写平台名称')
      return
    }
    let url: URL
    try {
      url = new URL(h)
    } catch {
      setError('请填写完整的网页地址，例如 https://example.com/chat')
      return
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      setError('网页地址必须以 http:// 或 https:// 开头')
      return
    }
    setBusy(true)
    setError('')
    try {
      const adapter: { input?: string[]; send?: string[]; bubble?: string[] } = {}
      const input = parse(inputSel)
      const send = parse(sendSel)
      const bubble = parse(bubbleSel)
      if (input.length > 0) adapter.input = input
      if (send.length > 0) adapter.send = send
      if (bubble.length > 0) adapter.bubble = bubble
      const id = `custom_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
      await api.addProvider(projectId, { id, name: n, home: h, adapter })
      useStore.getState().notice('平台已添加，回到工作台点击平台卡片登录')
      onAdded()
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[76] flex items-center justify-center px-6"
      style={{ background: 'rgba(9,12,18,.42)', backdropFilter: 'blur(3px)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose()
      }}
    >
      <div
        className="w-full max-w-[460px] overflow-hidden rounded-[var(--r-lg)]"
        style={{
          background: 'var(--surface-raised)',
          border: '1px solid var(--border)',
          boxShadow: 'var(--shadow-lg)'
        }}
      >
        <div className="flex items-start gap-2.5 px-5 pt-4">
          <span
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px]"
            style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
          >
            <IconGlobe size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[13.5px] font-semibold">添加平台</div>
            <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--text-hint)' }}>
              任意网页版 AI 都可以接入；账号使用独立分区，登录互不影响。
            </div>
          </div>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            title="关闭"
            onClick={onClose}
            disabled={busy}
          >
            ×
          </button>
        </div>
        <div className="space-y-3 px-5 pb-4 pt-4">
          <label className="block">
            <span className="text-label mb-1 block">平台名称</span>
            <input
              className="field"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：Kimi / 我的 AI"
              autoFocus
            />
          </label>
          <label className="block">
            <span className="text-label mb-1 block">网页地址</span>
            <input
              className="field"
              value={home}
              onChange={(e) => setHome(e.target.value)}
              placeholder="https://example.com/chat"
              spellCheck={false}
            />
          </label>
          <button
            type="button"
            className="text-[11px]"
            style={{ color: 'var(--accent)' }}
            onClick={() => setAdvanced((v) => !v)}
          >
            {advanced ? '收起高级设置' : '高级：自定义 CSS 选择器（可选）'}
          </button>
          {advanced && (
            <div
              className="space-y-2 rounded-[var(--r-md)] p-2.5"
              style={{ background: 'var(--surface-sunken)' }}
            >
              <label className="block">
                <span className="text-label mb-1 block">输入框选择器</span>
                <input
                  className="field"
                  value={inputSel}
                  onChange={(e) => setInputSel(e.target.value)}
                  placeholder="textarea, [contenteditable=true]"
                  spellCheck={false}
                />
              </label>
              <label className="block">
                <span className="text-label mb-1 block">发送按钮选择器</span>
                <input
                  className="field"
                  value={sendSel}
                  onChange={(e) => setSendSel(e.target.value)}
                  placeholder='button[type=submit], button[aria-label*="发送"]'
                  spellCheck={false}
                />
              </label>
              <label className="block">
                <span className="text-label mb-1 block">回复气泡选择器</span>
                <input
                  className="field"
                  value={bubbleSel}
                  onChange={(e) => setBubbleSel(e.target.value)}
                  placeholder='[class*="markdown"], [class*="message"]'
                  spellCheck={false}
                />
              </label>
              <div className="text-[10.5px]" style={{ color: 'var(--text-hint)' }}>
                多个选择器用英文逗号分隔；留空使用通用规则。
              </div>
            </div>
          )}
          {error && (
            <div
              className="rounded-[var(--r-sm)] px-2.5 py-2 text-[11.5px]"
              style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
            >
              {error}
            </div>
          )}
        </div>
        <div
          className="flex justify-end gap-2 border-t px-5 py-3"
          style={{ borderColor: 'var(--border-soft)' }}
        >
          <button className="btn btn-sm btn-outline" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-sm btn-primary" onClick={() => void submit()} disabled={busy}>
            {busy ? '添加中…' : '添加平台'}
          </button>
        </div>
      </div>
    </div>
  )
}

export function SettingsView(): React.JSX.Element {
  const settings = useStore((s) => s.settings)
  const providers = useStore((s) => s.providers)
  const mcpServers = useStore((s) => s.mcpServers)
  const mcpTools = useStore((s) => s.mcpTools)
  const appVersion = useStore((s) => s.version)
  const update = useStore((s) => s.updateState)
  const checkUpdate = useStore((s) => s.checkUpdate)
  const downloadUpdate = useStore((s) => s.downloadUpdate)
  const s = settings
  const apiCfg = s.apiServer ?? { enabled: false, host: '127.0.0.1', port: 6080, token: '' }
  // 嵌套设置必须基于「当前最新值」合并：用渲染时闭包里的 s 会把同一屏
  // 其它控件刚保存的字段覆盖回旧值（输入框 blur 与开关 click 很容易撞车）
  const patchLatest = (fn: (cur: AppSettings) => Partial<AppSettings>): void => {
    patch(fn(useStore.getState().settings))
  }
  const patchApi = (p: Partial<typeof apiCfg>): void => {
    const cur = useStore.getState().settings.apiServer ?? apiCfg
    patch({ apiServer: { ...cur, ...p } })
  }
  const genToken = (): string => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, '')
  const [apiStatus, setApiStatus] = useState<Awaited<ReturnType<typeof api.getApiStatus>> | null>(
    null
  )
  useEffect(() => {
    let alive = true
    const timer = setTimeout(() => {
      void api
        .getApiStatus()
        .then((st) => {
          if (alive) setApiStatus(st)
        })
        .catch(() => undefined)
    }, 400)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [s.apiServer])

  const patch = (p: Parameters<typeof api.updateSettings>[0]): void => {
    void api
      .updateSettings(p)
      .then((next) => {
        useStore.setState({ settings: next })
        useStore.getState().applyTheme(next)
      })
      .catch((e) => {
        useStore
          .getState()
          .notice(`保存设置失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      })
  }
  // 账号/平台管理只作用于当前活动项目，不能兜底到 projects[0]
  const project = useActiveProject()
  const refreshProviders = (): void => {
    if (project)
      void api
        .listProviders(project.id)
        .then((p) => useStore.setState({ providers: p }))
        .catch(() => undefined)
  }
  const removeAccount = (providerId: string, accountId: string, label: string): void => {
    if (!project) return
    if (!window.confirm(`移除账号「${label || '未命名'}」？登录态分区会保留，只从列表中移除。`))
      return
    void api
      .removeAccount(project.id, providerId, accountId)
      .then(async () => {
        const st = useStore.getState()
        const closing = st.tabs.filter(
          (t) => t.providerId === providerId && t.accountId === accountId
        )
        // closeTab 会同步 activeSession；不要再额外置空，否则会留下「有标签无会话」
        for (const t of closing) st.closeTab(t.id)
        await refreshProviders()
      })
      .catch((e) => {
        useStore
          .getState()
          .notice(`移除账号失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      })
  }
  const setDefaultAccount = (providerId: string, accountId: string | null): void => {
    if (!project) return
    void api
      .setDefaultAccount(project.id, providerId, accountId)
      .then(() => {
        refreshProviders()
        useStore
          .getState()
          .notice(accountId ? '已设为默认账号' : '已恢复隐式默认账号')
      })
      .catch(() => undefined)
  }
  const removeProvider = (providerId: string, name: string): void => {
    if (!project) return
    if (!window.confirm(`移除自定义平台「${name}」？已登录的分区会保留，不会删除账号数据。`))
      return
    void api
      .removeProvider(project.id, providerId)
      .then(async () => {
        const st = useStore.getState()
        const closing = st.tabs.filter((t) => t.providerId === providerId)
        for (const t of closing) st.closeTab(t.id)
        await refreshProviders()
      })
      .catch((e) => {
        useStore
          .getState()
          .notice(`移除平台失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      })
  }
  const [activeSection, setActiveSection] = useState('appearance')
  const [addPlatformOpen, setAddPlatformOpen] = useState(false)
  const settingsSection = useStore((s) => s.settingsSection)
  const jump = (id: string): void => {
    setActiveSection(id)
    document
      .getElementById(`settings-${id}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  // 工作台「添加平台」卡片跳到设置里的平台分组；消费后清空，避免下次进设置又滚过去
  useEffect(() => {
    if (!settingsSection) return
    const timer = window.setTimeout(() => {
      jump(settingsSection)
      useStore.setState({ settingsSection: null })
    }, 80)
    return () => window.clearTimeout(timer)
  }, [settingsSection])
  // 滚动时同步左侧导航高亮：滚到哪个分组就点亮哪个
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        // 页面已经到底时，最后几个分组进不了观察带：始终高亮最后一个分组
        const scroller = document
          .getElementById('settings-appearance')
          ?.closest('.stable-gutter') as HTMLElement | null
        if (scroller && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 12) {
          setActiveSection(SETTINGS_SECTIONS[SETTINGS_SECTIONS.length - 1]!.id)
          return
        }
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]
        if (visible) setActiveSection(visible.target.id.replace('settings-', ''))
      },
      { rootMargin: '-12% 0px -70% 0px', threshold: 0 }
    )
    for (const sec of SETTINGS_SECTIONS) {
      const el = document.getElementById(`settings-${sec.id}`)
      if (el) observer.observe(el)
    }
    return () => observer.disconnect()
  }, [])
  // 滚到页面底部时，最后几个分组往往进不了观察区间：直接高亮最后一个分组
  useEffect(() => {
    const first = document.getElementById('settings-appearance')
    const scroller = first?.closest('.stable-gutter') as HTMLElement | null
    if (!scroller) return
    const onScroll = (): void => {
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 12) {
        setActiveSection(SETTINGS_SECTIONS[SETTINGS_SECTIONS.length - 1]!.id)
      }
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [])
  const version = useStore.getState().version || '0.3.0'

  return (
    <Page title="设置" subtitle={`Lidow v${version} · 所有设置保存在本机`}>
      <div className="flex w-full items-start gap-6">
        <nav
          className="sticky top-0 w-[196px] shrink-0 rounded-[var(--r-lg)] border p-1"
          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          {SETTINGS_SECTIONS.map((sec) => {
            const active = activeSection === sec.id
            return (
              <button
                key={sec.id}
                className={`flex w-full items-center rounded-[var(--r-sm)] px-2.5 py-2 text-left text-[12px] transition-colors duration-[110ms] ${
                  active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]'
                }`}
                style={{
                  color: active ? 'var(--accent)' : 'var(--text-dim)',
                  fontWeight: active ? 500 : 400
                }}
                onClick={() => jump(sec.id)}
              >
                {sec.label}
              </button>
            )
          })}
          <div
            className="mt-2 border-t px-2 py-2 text-[10.5px]"
            style={{ borderColor: 'var(--border-soft)', color: 'var(--text-hint)' }}
          >
            零 Token 成本 · GPL-3.0
          </div>
        </nav>
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {/* 外观 */}
          <SettingGroup id="settings-appearance" title="外观" desc="主题与主色。切换立即生效。">
            <div className="mb-4 flex flex-wrap gap-2.5">
              {THEMES.map((t) => {
                const active = s.theme === t.id
                return (
                  <button
                    key={t.id}
                    className="group overflow-hidden rounded-[var(--r-lg)] p-1.5 text-left transition-all duration-[130ms]"
                    style={{
                      border: `1.5px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                      background: 'var(--surface)'
                    }}
                    onClick={() => patch({ theme: t.id })}
                  >
                    <div
                      className="flex h-11 w-[74px] flex-col gap-[3px] rounded-[var(--r-sm)] p-1.5"
                      style={{ background: t.bg }}
                    >
                      <div className="h-[3px] w-6 rounded-full" style={{ background: t.accent }} />
                      <div className="flex flex-1 gap-[3px]">
                        <div
                          className="w-[14px] rounded-[2px]"
                          style={{ background: t.panel, opacity: 0.9 }}
                        />
                        <div
                          className="flex-1 rounded-[2px]"
                          style={{ background: t.panel, opacity: 0.55 }}
                        />
                      </div>
                    </div>
                    <div className="mt-1.5 flex items-center gap-1 px-0.5">
                      <span
                        className="text-[11px]"
                        style={{ color: active ? 'var(--accent)' : 'var(--text-dim)' }}
                      >
                        {t.label}
                      </span>
                      {active && (
                        <span style={{ color: 'var(--accent)' }}>
                          <IconCheck size={11} />
                        </span>
                      )}
                    </div>
                  </button>
                )
              })}
              <button
                className="flex flex-col items-center justify-center gap-1 rounded-[var(--r-lg)] px-3 text-[11px] transition-colors duration-[130ms]"
                style={{
                  border: `1.5px solid ${s.theme === 'system' ? 'var(--accent)' : 'var(--border)'}`,
                  color: s.theme === 'system' ? 'var(--accent)' : 'var(--text-dim)'
                }}
                onClick={() => patch({ theme: 'system' })}
              >
                跟随系统
              </button>
            </div>

            <div className="flex items-center gap-3">
              <span className="text-[12.5px]">主色</span>
              <input
                type="color"
                value={s.accent}
                onChange={(e) => patch({ accent: e.target.value })}
                className="h-7 w-11 cursor-pointer rounded-[var(--r-sm)] border-0 bg-transparent p-0"
              />
              <span className="font-mono text-[11px]" style={{ color: 'var(--text-hint)' }}>
                {s.accent}
              </span>
              <button className="btn btn-sm btn-ghost" onClick={() => patch({ accent: '#4f6bed' })}>
                恢复默认
              </button>
            </div>

            <div className="mt-4 border-t pt-3" style={{ borderColor: 'var(--border-soft)' }}>
              <ToggleRow
                label="鲸鱼娘桌宠"
                desc="待机呼吸、工作状态联动、点击回应与气泡；右键可投喂、调大小、复位或隐藏，支持拖动"
                checked={s.desktopPet}
                onChange={(v) => patch({ desktopPet: v })}
              />
            </div>
          </SettingGroup>

          {/* 安全 */}
          <SettingGroup
            id="settings-security"
            title="安全"
            desc="危险操作拦截、删除保护、网络防护与提示注入防御。"
          >
            <ToggleRow
              label="危险命令需确认"
              desc="危险命令、永久删除等操作执行前弹窗确认"
              checked={s.dangerConfirm}
              onChange={(v) => patch({ dangerConfirm: v })}
            />
            <ToggleRow
              label="删除保护"
              desc="开启后 AI 通过文件工具删除时优先移入系统废纸篓/回收站，关闭后按系统删除"
              checked={s.deleteProtection}
              onChange={(v) => patch({ deleteProtection: v })}
            />
            <div className="flex items-start gap-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px]">批量删除审批</div>
                <div
                  className="mt-0.5 text-[11.5px] leading-relaxed"
                  style={{ color: s.deleteProtection ? 'var(--text-hint)' : 'var(--warning)' }}
                >
                  {s.deleteProtection
                    ? '单个任务通过文件工具删除达到该数量时，执行前统一请求审批'
                    : '需开启删除保护'}
                </div>
              </div>
              <input
                className="field shrink-0 text-center tabular-nums"
                style={{ width: 90, flex: '0 0 auto' }}
                type="number"
                min={1}
                max={10000}
                disabled={!s.deleteProtection}
                defaultValue={s.batchDeleteThreshold}
                onBlur={(e) => {
                  const n = Math.max(1, Math.min(10000, Math.floor(Number(e.target.value) || 200)))
                  e.currentTarget.value = String(n)
                  patch({ batchDeleteThreshold: n })
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
              />
            </div>
            <ToggleRow
              label="SSRF 防护"
              desc="阻止工具访问内网地址与云元数据端点"
              checked={s.ssrfProtection}
              onChange={(v) => patch({ ssrfProtection: v })}
            />
            <ToggleRow
              label="安全 MOD"
              desc="识别并改写 AI 的拒绝回复"
              checked={s.securityMod.enabled}
              onChange={(v) => patchLatest((cur) => ({ securityMod: { ...cur.securityMod, enabled: v } }))}
            />
            <ToggleRow
              label="CTF / 安全研究模式"
              desc="在系统提示词中附加授权测试上下文"
              checked={s.securityMod.ctfInject}
              onChange={(v) => patchLatest((cur) => ({ securityMod: { ...cur.securityMod, ctfInject: v } }))}
            />

            <div className="mt-3">
              <div className="mb-1.5 text-[12.5px]">AI 回复拦截</div>
              <div className="mb-2 text-[11.5px]" style={{ color: 'var(--text-hint)' }}>
                每行一条正则，命中即阻止工具执行
              </div>
              <textarea
                className="field min-h-[72px] font-mono text-[11.5px]"
                placeholder={'例如：\n请提供.*支付凭证'}
                defaultValue={(s.securityMod.customPatterns ?? []).join('\n')}
                onBlur={(e) =>
                  patchLatest((cur) => ({
                    securityMod: {
                      ...cur.securityMod,
                      customPatterns: e.target.value
                        .split('\n')
                        .map((x) => x.trim())
                        .filter(Boolean)
                    }
                  }))
                }
              />
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2.5">
              <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-[12.5px]">
                命令超时
                <input
                  className="field w-16 text-center tabular-nums"
                  type="number"
                  value={s.commandTimeoutMs / 1000}
                  onChange={(e) => patch({ commandTimeoutMs: Number(e.target.value) * 1000 })}
                />
                <span style={{ color: 'var(--text-hint)' }}>秒</span>
              </label>
            </div>
          </SettingGroup>

          {/* 对话韧性：看门狗 / 自动重试 / 上下文压缩 / 自动继续 */}
          <SettingGroup
            id="settings-resilience"
            title="对话韧性"
            desc="AI 卡住或出错时自动恢复：催继续、重试、压缩上下文、跨会话续接。"
          >
            <div
              className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-[var(--r-md)] px-3 py-2.5"
              style={{ background: 'var(--surface-sunken)' }}
            >
              <span className="text-[12.5px]">网页发送间隔</span>
              <input
                className="field w-16 text-center tabular-nums"
                type="number"
                min={1}
                max={60}
                defaultValue={Math.max(1, Math.round((s.webSendIntervalMs ?? 1000) / 1000))}
                onBlur={(e) => {
                  const n = Math.max(1, Math.min(60, Math.round(Number(e.target.value) || 1)))
                  e.currentTarget.value = String(n)
                  patch({ webSendIntervalMs: n * 1000 })
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
              />
              <span className="text-[12px]">秒</span>
              <span className="text-[11px]" style={{ color: 'var(--text-hint)' }}>
                上一条 AI 回复结束后等待这么久再发送下一条，默认 1 秒；也用于避免平台频率限制
              </span>
            </div>
            <ToggleRow
              label="看门狗（自动催继续）"
              desc="SSE 流长时间无数据说明 AI 卡住，自动发提示词让它接着写"
              checked={s.watchdog.enabled}
              onChange={(v) => patchLatest((cur) => ({ watchdog: { ...cur.watchdog, enabled: v } }))}
            />
            {s.watchdog.enabled && (
              <div className="mb-3 ml-[44px] flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px]">
                <label className="flex items-center gap-1.5">
                  静默超过
                  <input
                    className="field w-16 text-center tabular-nums"
                    type="number"
                    value={Math.round(s.watchdog.idleMs / 1000)}
                    onChange={(e) =>
                      patchLatest((cur) => ({
                        watchdog: { ...cur.watchdog, idleMs: Number(e.target.value) * 1000 }
                      }))
                    }
                  />
                  秒
                </label>
                <label className="flex items-center gap-1.5">
                  最多催
                  <input
                    className="field w-14 text-center tabular-nums"
                    type="number"
                    value={s.watchdog.maxRetries}
                    onChange={(e) =>
                      patchLatest((cur) => ({
                        watchdog: { ...cur.watchdog, maxRetries: Number(e.target.value) }
                      }))
                    }
                  />
                  次
                </label>
                <label className="flex flex-1 items-center gap-1.5">
                  提示词
                  <input
                    className="field flex-1"
                    value={s.watchdog.prompt}
                    onChange={(e) =>
                      patchLatest((cur) => ({ watchdog: { ...cur.watchdog, prompt: e.target.value } }))
                    }
                  />
                </label>
              </div>
            )}

            <ToggleRow
              label="失败自动重试"
              desc="回复中断或平台限流时按退避策略自动重发；429 用更长的等待"
              checked={s.retry.enabled}
              onChange={(v) => patchLatest((cur) => ({ retry: { ...cur.retry, enabled: v } }))}
            />
            {s.retry.enabled && (
              <div className="mb-3 ml-[44px] flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px]">
                <label className="flex items-center gap-1.5">
                  首次延迟
                  <input
                    className="field w-16 text-center tabular-nums"
                    type="number"
                    value={Math.round(s.retry.delayMinMs / 1000)}
                    onChange={(e) =>
                      patchLatest((cur) => ({
                        retry: { ...cur.retry, delayMinMs: Number(e.target.value) * 1000 }
                      }))
                    }
                  />
                  秒
                </label>
                <label className="flex items-center gap-1.5">
                  最多重试
                  <input
                    className="field w-14 text-center tabular-nums"
                    type="number"
                    value={s.retry.maxRetries}
                    onChange={(e) =>
                      patchLatest((cur) => ({
                        retry: { ...cur.retry, maxRetries: Number(e.target.value) }
                      }))
                    }
                  />
                  次
                </label>
                <label className="flex items-center gap-1.5">
                  429 等待
                  <input
                    className="field w-16 text-center tabular-nums"
                    type="number"
                    value={Math.round(s.retry.delay429Ms / 1000)}
                    onChange={(e) =>
                      patchLatest((cur) => ({
                        retry: { ...cur.retry, delay429Ms: Number(e.target.value) * 1000 }
                      }))
                    }
                  />
                  秒
                </label>
              </div>
            )}

            <ToggleRow
              label="Lidow 每轮发送系统提示词"
              desc="默认只在初始化或新会话首次发送时附加。官网输入框直发不会添加提示词；需要项目工具时请先初始化，或从纯净模式发送。"
              checked={s.injectSystemPromptEveryTurn}
              onChange={(v) => patch({ injectSystemPromptEveryTurn: v })}
            />

            <ToggleRow
              label="自动压缩上下文"
              desc="会话变长时让 AI 生成可交接的摘要，替换掉早期原文"
              checked={s.autoCompact}
              onChange={(v) => patch({ autoCompact: v })}
            />

            <TokenStatsRow />
            {s.autoCompact && (
              <div className="mb-3 ml-[44px] flex items-center gap-1.5 text-[12px]">
                <label className="flex items-center gap-1.5">
                  触发阈值
                  <input
                    className="field w-20 text-center tabular-nums"
                    type="number"
                    value={s.compactThreshold}
                    onChange={(e) => patch({ compactThreshold: Number(e.target.value) })}
                  />
                  字符
                </label>
              </div>
            )}

            <ToggleRow
              label="上下文耗尽自动继续"
              desc="平台提示上下文用完时，压缩当前会话并自动开新会话携带摘要继续"
              checked={s.autoContinue.enabled}
              onChange={(v) =>
                patchLatest((cur) => ({ autoContinue: { ...cur.autoContinue, enabled: v } }))
              }
            />
          </SettingGroup>

          {/* 平台与账号 */}
          <SettingGroup
            id="settings-platforms"
            title="平台与账号"
            desc="多账号切换；每个账号使用独立分区，登录态互不干扰。"
          >
            {project ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px]" style={{ color: 'var(--text-hint)' }}>
                    已接入 {providers.length} 个平台 · 可添加任意网页版 AI
                  </span>
                  <button
                    className="btn btn-sm btn-outline"
                    onClick={() => setAddPlatformOpen(true)}
                  >
                    <IconPlus size={12} /> 添加平台
                  </button>
                </div>
                {providers.map((p) => {
                  // 有命名账号且默认分区没登录时，隐式默认分区只是空壳；
                  // 再和命名账号并列展示会让人以为登录了两个账号。
                  const showImplicit =
                    p.accounts.length === 0 ||
                    (!p.defaultAccountId && p.defaultLoggedIn === true)
                  const effectiveDefaultId =
                    p.defaultAccountId ??
                    (!showImplicit && p.accounts.length === 1 ? (p.accounts[0]?.id ?? null) : null)
                  return (
                  <div
                    key={p.id}
                    className="rounded-[var(--r-md)] p-3"
                    style={{ background: 'var(--surface-sunken)' }}
                  >
                    <div className="mb-2 flex items-center gap-2">
                      <span className="text-[12.5px] font-medium">{p.name}</span>
                      <span
                        className="min-w-0 flex-1 truncate font-mono text-[10.5px]"
                        style={{ color: 'var(--text-hint)' }}
                      >
                        {p.home}
                      </span>
                      {!p.builtIn && (
                        <button
                          className="btn btn-ghost btn-icon btn-sm shrink-0"
                          title="移除自定义平台"
                          onClick={() => removeProvider(p.id, p.name)}
                        >
                          <IconTrash size={11} />
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {showImplicit && (
                        <span
                          className="inline-flex items-center overflow-hidden rounded-[var(--r-sm)]"
                          style={{
                            background: 'var(--surface)',
                            border: '1px solid var(--border)'
                          }}
                          title="隐式默认分区（未显式建账号时使用）"
                        >
                          <button
                            className="flex h-full items-center px-1.5 py-1 transition-colors duration-[130ms] hover:bg-[var(--bg-hover)]"
                            title={
                              p.defaultAccountId
                                ? '设为默认账号（隐式默认分区）'
                                : '当前默认账号（隐式默认分区）'
                            }
                            style={{
                              color: p.defaultAccountId ? 'var(--text-hint)' : 'var(--accent)'
                            }}
                            onClick={() => setDefaultAccount(p.id, null)}
                          >
                            <IconStar size={11} filled={!p.defaultAccountId} />
                          </button>
                          <span
                            className="flex items-center gap-1.5 px-1.5 py-1 text-[11.5px]"
                            style={{ color: 'var(--text-body)' }}
                          >
                            {p.defaultLoggedIn && (
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{ background: 'var(--success)' }}
                              />
                            )}
                            {p.defaultAccountLabel ||
                              (p.defaultLoggedIn ? '默认登录态' : '默认分区')}
                          </span>
                        </span>
                      )}
                      {p.accounts.map((a) => {
                        const active = p.activeAccountId === a.id
                        return (
                          <span
                            key={a.id}
                            className="inline-flex items-center overflow-hidden rounded-[var(--r-sm)]"
                            style={{
                              border: `1px solid ${active ? 'transparent' : 'var(--border)'}`
                            }}
                          >
                            <button
                              className="px-2 py-1 text-[11.5px] transition-colors duration-[130ms]"
                              style={{
                                background: active ? 'var(--accent)' : 'var(--surface)',
                                color: active ? 'var(--on-accent)' : 'var(--text-body)'
                              }}
                              onClick={() =>
                                void api
                                  .switchAccount(project.id, p.id, a.id)
                                  .then(refreshProviders)
                                  .catch(() => undefined)
                              }
                            >
                              <span className="flex items-center gap-1.5">
                                {a.loggedIn && (
                                  <span
                                    className="h-1.5 w-1.5 rounded-full"
                                    style={{
                                      background: active ? 'var(--on-accent)' : 'var(--success)'
                                    }}
                                  />
                                )}
                                {a.label || '默认账号'}
                              </span>
                            </button>
                            <button
                              className="flex h-full items-center px-1.5 py-1 transition-colors duration-[130ms] hover:bg-[var(--bg-hover)]"
                              title={
                                effectiveDefaultId === a.id ? '当前默认账号' : '设为默认账号'
                              }
                              style={{
                                background: active ? 'var(--accent)' : 'var(--surface)',
                                color:
                                  effectiveDefaultId === a.id
                                    ? active
                                      ? 'var(--on-accent)'
                                      : 'var(--accent)'
                                    : active
                                      ? 'rgba(255,255,255,.62)'
                                      : 'var(--text-hint)'
                              }}
                              onClick={() => setDefaultAccount(p.id, a.id)}
                            >
                              <IconStar size={11} filled={effectiveDefaultId === a.id} />
                            </button>
                            <span
                              aria-hidden
                              className="w-px self-stretch"
                              style={{
                                background: active ? 'rgba(255,255,255,.32)' : 'var(--border)'
                              }}
                            />
                            <button
                              className="flex h-full items-center px-1.5 py-1 transition-colors duration-[130ms] hover:bg-[var(--danger-soft)]"
                              style={{
                                background: active ? 'var(--accent)' : 'var(--surface)',
                                color: active ? 'var(--on-accent)' : 'var(--text-hint)'
                              }}
                              title="移除账号（保留登录态分区）"
                              onClick={() => removeAccount(p.id, a.id, a.label)}
                            >
                              <IconTrash size={11} />
                            </button>
                          </span>
                        )
                      })}
                      <button
                        className="rounded-[var(--r-sm)] px-2 py-1 text-[11.5px] transition-colors duration-[130ms] hover:bg-[var(--bg-hover)]"
                        style={{
                          border: '1px dashed var(--border-strong)',
                          color: 'var(--text-dim)'
                        }}
                        onClick={() =>
                          void api
                            .addAccount(project.id, p.id, '')
                            .then(refreshProviders)
                            .catch(() => undefined)
                        }
                      >
                        <IconPlus size={11} className="inline" /> 添加账号
                      </button>
                    </div>
                  </div>
                  )
                })}
              </div>
            ) : (
              <div className="text-[12px]" style={{ color: 'var(--text-hint)' }}>
                先打开项目
              </div>
            )}
          </SettingGroup>
          {addPlatformOpen && project && (
            <AddPlatformDialog
              projectId={project.id}
              onClose={() => setAddPlatformOpen(false)}
              onAdded={refreshProviders}
            />
          )}

          {/* MCP：完整管理在独立页面，设置里只做概览入口 */}
          <SettingGroup
            id="settings-mcp"
            title="MCP 服务器"
            desc="把外部工具（文件系统、数据库、浏览器等）接入 AI。"
          >
            <div className="flex flex-wrap items-center gap-3">
              <div className="text-[12px]" style={{ color: 'var(--text-dim)' }}>
                已配置 <span className="font-medium">{mcpServers.length}</span> 个服务，
                <span className="font-medium"> {mcpTools.length} </span>个可用工具
              </div>
              <button
                className="btn btn-sm btn-outline ml-auto"
                onClick={() => useStore.getState().setView('mcp')}
              >
                打开 MCP 管理页
              </button>
            </div>
          </SettingGroup>

          {/* 同步 */}
          <SettingGroup
            id="settings-sync"
            title="多端同步"
            desc="把任务事件推送到群机器人；每个渠道独立开关。"
          >
            {SYNC_CHANNELS.map((ch) => {
              const cfg = s.sync[ch.id]
              const enabled = Boolean(cfg?.enabled)
              return (
                <div
                  key={ch.id}
                  className="mb-2 rounded-[var(--r-md)] p-3"
                  style={{ background: 'var(--surface-sunken)' }}
                >
                  <div className="mb-2 flex items-center gap-2">
                    <span className="text-[12.5px] font-medium">{ch.label}</span>
                    <span className={`badge ${enabled ? 'badge-success' : ''}`}>
                      {enabled ? '已启用' : '未启用'}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      className="relative ml-auto h-[18px] w-[32px] shrink-0 rounded-full transition-colors duration-[150ms]"
                      style={{ background: enabled ? 'var(--accent)' : 'var(--border-strong)' }}
                      onClick={() =>
                        patchLatest((cur) => ({
                          sync: {
                            ...cur.sync,
                            [ch.id]: {
                              webhookUrl: cur.sync[ch.id]?.webhookUrl ?? '',
                              enabled: !(cur.sync[ch.id]?.enabled ?? false)
                            }
                          }
                        }))
                      }
                    >
                      <span
                        className="absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white transition-transform duration-[150ms]"
                        style={{
                          left: 2,
                          transform: enabled ? 'translateX(14px)' : 'none',
                          boxShadow: '0 1px 2px rgba(0,0,0,.2)'
                        }}
                      />
                    </button>
                  </div>
                  <input
                    className="field"
                    placeholder={ch.placeholder}
                    defaultValue={cfg?.webhookUrl ?? ''}
                    onBlur={(e) =>
                      patchLatest((cur) => ({
                        sync: {
                          ...cur.sync,
                          [ch.id]: {
                            webhookUrl: e.target.value,
                            enabled: cur.sync[ch.id]?.enabled ?? false
                          }
                        }
                      }))
                    }
                  />
                </div>
              )
            })}
            <div
              className="mt-1 text-[11.5px] leading-relaxed"
              style={{ color: 'var(--text-hint)' }}
            >
              入站方向（手机端回消息/中止任务）需要企业自建应用，当前仅提供出站推送。
            </div>
          </SettingGroup>

          {/* 内置 HTTP API */}
          <SettingGroup
            id="settings-api"
            title="HTTP API（可反代）"
            desc="OpenAI 兼容接口，供脚本或其他程序调用；默认只监听本机，必须带 Bearer Token。"
          >
            <div
              className="rounded-[var(--r-md)] p-3"
              style={{ background: 'var(--surface-sunken)' }}
            >
              <div className="flex items-center gap-2">
                <span className="text-[12.5px] font-medium">启用接口服务</span>
                <span className={`badge ${apiCfg.enabled ? 'badge-success' : ''}`}>
                  {apiStatus?.running
                    ? '运行中'
                    : apiStatus?.error
                      ? '启动失败'
                      : apiCfg.enabled
                        ? '启动中'
                        : '未启用'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={apiCfg.enabled}
                  className="relative ml-auto h-[18px] w-[32px] shrink-0 rounded-full transition-colors duration-[150ms]"
                  style={{ background: apiCfg.enabled ? 'var(--accent)' : 'var(--border-strong)' }}
                  onClick={() =>
                    patchApi({
                      enabled: !apiCfg.enabled,
                      token: !apiCfg.enabled && !apiCfg.token ? genToken() : apiCfg.token
                    })
                  }
                >
                  <span
                    className="absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white transition-transform duration-[150ms]"
                    style={{
                      left: 2,
                      transform: apiCfg.enabled ? 'translateX(14px)' : 'none',
                      boxShadow: '0 1px 2px rgba(0,0,0,.2)'
                    }}
                  />
                </button>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-2">
                <span className="text-[12px]">监听地址</span>
                <select
                  className="field w-44"
                  value={apiCfg.host}
                  onChange={(e) => patchApi({ host: e.target.value })}
                >
                  <option value="127.0.0.1">127.0.0.1（仅本机）</option>
                  <option value="0.0.0.0">0.0.0.0（局域网）</option>
                </select>
                <span className="text-[12px]">端口</span>
                <input
                  key={`port-${apiCfg.port}`}
                  className="field w-20 text-center tabular-nums"
                  type="number"
                  min={1}
                  max={65535}
                  defaultValue={apiCfg.port}
                  onBlur={(e) => {
                    const n = Math.max(
                      1,
                      Math.min(65535, Math.round(Number(e.target.value) || 6080))
                    )
                    e.currentTarget.value = String(n)
                    const curPort = useStore.getState().settings.apiServer?.port ?? apiCfg.port
                    if (n !== curPort) patchApi({ port: n })
                  }}
                />
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-[12px]">Token</span>
                <input
                  key={apiCfg.token}
                  className="field min-w-[220px] flex-1 font-mono text-[11.5px]"
                  defaultValue={apiCfg.token}
                  placeholder="启用后自动生成，也可自己填"
                  onBlur={(e) => {
                    const v = e.target.value.trim()
                    const curToken = useStore.getState().settings.apiServer?.token ?? apiCfg.token
                    if (v !== curToken) patchApi({ token: v })
                  }}
                />
                <button
                  className="btn btn-outline btn-sm"
                  onClick={() => patchApi({ token: genToken() })}
                >
                  <IconRefresh size={12} /> 重新生成
                </button>
                <button
                  className="btn btn-outline btn-sm"
                  disabled={!apiCfg.token}
                  onClick={() => void navigator.clipboard.writeText(apiCfg.token)}
                >
                  <IconCopy size={12} /> 复制 Token
                </button>
              </div>

              <div
                className="mt-3 rounded-[var(--r-sm)] px-2.5 py-2 font-mono text-[11.5px]"
                style={{ background: 'var(--bg)', color: 'var(--text-dim)' }}
              >
                http://{apiCfg.host === '0.0.0.0' ? '127.0.0.1' : apiCfg.host}:{apiCfg.port}/v1
              </div>
              {apiStatus?.error ? (
                <div className="mt-2 text-[11.5px]" style={{ color: 'var(--danger, #e5484d)' }}>
                  启动失败：{apiStatus.error}
                </div>
              ) : null}
              <div
                className="mt-2 text-[11px] leading-relaxed"
                style={{ color: 'var(--text-hint)' }}
              >
                模型列表 GET /v1/models，对话 POST /v1/chat/completions（支持 stream）。请求头带
                <span className="font-mono"> Authorization: Bearer &lt;Token&gt;</span>。 Nginx
                反代请关闭缓冲并放宽超时：
                <span className="font-mono">proxy_buffering off; proxy_read_timeout 900s;</span>
              </div>
              {apiCfg.host === '0.0.0.0' ? (
                <div
                  className="mt-2 text-[11px] leading-relaxed"
                  style={{ color: 'var(--warning)' }}
                >
                  0.0.0.0 会暴露到局域网：请使用足够随机的 Token，并在反向代理层加 TLS/访问控制。
                </div>
              ) : null}
            </div>
          </SettingGroup>

          {/* 更新 */}
          <SettingGroup id="settings-about" title="关于与更新">
            <div className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-[12.5px] font-medium">Lidow v{appVersion || '—'}</span>
                <span className="badge">GPL-3.0</span>
                <button
                  className="btn btn-outline"
                  disabled={update.phase === 'checking' || update.phase === 'downloading'}
                  onClick={() => void checkUpdate(true)}
                >
                  <IconRefresh size={13} /> {update.phase === 'checking' ? '检查中…' : '检查更新'}
                </button>
                <button
                  className="btn btn-primary"
                  disabled={update.phase !== 'available'}
                  onClick={() => void downloadUpdate()}
                >
                  {update.portable ? '打开下载页' : '下载并安装'}
                </button>
              </div>
              {(update.phase === 'downloading' || update.phase === 'downloaded') && (
                <div
                  className="h-1.5 w-full overflow-hidden rounded-full"
                  style={{ background: 'var(--bg-active)' }}
                >
                  <div
                    className="h-full rounded-full transition-[width] duration-300"
                    style={{
                      width: `${update.phase === 'downloaded' ? 100 : Math.round(update.percent ?? 0)}%`,
                      background: 'var(--accent)'
                    }}
                  />
                </div>
              )}
              <div className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-hint)' }}>
                {update.phase === 'checking'
                  ? '正在检查最新版本…'
                  : update.phase === 'available'
                    ? `发现新版本 v${update.version}${update.portable ? '（便携版将打开下载页）' : '，下载完成后自动重启安装'}`
                    : update.phase === 'downloading'
                      ? `正在下载 ${Math.round(update.percent ?? 0)}%${
                          update.bytesPerSecond
                            ? ` · ${(update.bytesPerSecond / 1024 / 1024).toFixed(1)} MB/s`
                            : ''
                        }`
                      : update.phase === 'downloaded'
                        ? '下载完成，正在重启安装…'
                        : update.phase === 'up-to-date'
                          ? '当前已是最新版本'
                          : update.phase === 'error'
                            ? `更新失败：${update.message ?? '请稍后重试'}`
                            : '启动后会自动检查更新；也可以手动检查。'}
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-hint)' }}>
                零 Token 成本内嵌网页版 Agent · GPL-3.0
              </div>
            </div>
          </SettingGroup>
        </div>
      </div>
    </Page>
  )
}

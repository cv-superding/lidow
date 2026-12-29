import {
  Fragment,
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { createPortal } from 'react-dom'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import hljs from 'highlight.js'
import { useStore, useActiveProject, WEB_MODE, type ReviewFile } from '../store'
import { api } from '../api'
import { waitWebviewWcId, webviewWcId } from '../webviews'
import { codeFences, stripCitationMarkers, stripToolArtifacts } from '../textClean'
import { toolLabel } from '../toolLabels'
import { canSubmitPrompt } from '../composerState'
import { ToolCard } from './ToolCard'
import { ComposerToggle } from './ComposerToggle'
import { externalHttpUrl } from '@shared/navigation'
import { PureToolbar } from './TitleBar'
import type { ChatAttachment, ChatTurn, ModelPickerInfo, SkillMeta, ToolResult } from '@shared/types'
import {
  IconArrowUp,
  IconStop,
  IconChevronRight,
  IconSpark,
  IconCheck,
  IconAttach,
  IconShield,
  IconBulb,
  IconHand,
  IconEye,
  IconChevronDown,
  IconClose,
  IconDiff,
  IconFolder,
  IconFile,
  IconCopy,
  IconEdit,
  IconBrain,
  IconGlobe,
  IconWhale
} from './icons'

const SLASH_COMMANDS = [
  { cmd: '/compact', desc: '手动压缩上下文' },
  { cmd: '/new', desc: '新建会话' },
  { cmd: '/plan', desc: '要求 AI 先拆解任务计划' },
  { cmd: '/memory', desc: '让 AI 记住当前要点' }
]

/** 与主进程 parser 同款：识别 lidow 工具块围栏（渲染侧清理见 ../textClean） */

/** 空态快捷起手式：点一下把提示词填进输入框 */
const QUICK_STARTS: { title: string; desc: string; prompt: string }[] = [
  {
    title: '了解这个项目',
    desc: '扫描目录结构与依赖，给出一份项目说明',
    prompt:
      '先读一下这个项目的结构和关键配置，然后给我一份简洁的项目说明：技术栈、入口文件、主要模块。'
  },
  {
    title: '创建文件',
    desc: '用 write 工具在工作目录里写一个新文件',
    prompt: '用 write 工具在当前项目根目录创建 hello.txt，内容为：Hello from Lidow'
  },
  {
    title: '查找代码',
    desc: '在整个项目里搜索符号或关键字',
    prompt: '用 grep 工具搜索项目里所有 TODO 注释，按文件分组列出。'
  },
  {
    title: '跑一次构建',
    desc: '执行 build 并分析失败原因',
    prompt: '执行项目的构建命令，如果失败请分析报错原因并给出修复方案。'
  }
]

/**
 * 单块 markdown 渲染。流式阶段按「块」拆分后复用本组件：
 * 已闭合的块文本不再变化，memo 会直接跳过解析，只重算最后一块
 * （对照 cuckoo：它用 marked 重绘单个节点；这里用块级 memo 达到同样的增量效果）。
 */
const MarkdownContent = memo(function MarkdownContent({
  text,
  streaming = false
}: {
  text: string
  streaming?: boolean
}): React.JSX.Element {
  // 普通单行不必每个片段都建立 Markdown/数学解析器。只放行无歧义的文字与标点，
  // 追加语法标记后整段立即回到标准解析路径，最终正文也仍走完整解析。
  if (streaming && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ，。！？；：“”‘’、（）《》…—,;!?']*$/u.test(text)) {
    return <p>{text}</p>
  }
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeKatex]}
      components={{
        a({ href, children }) {
          const rawHref = (href ?? '').trim()
          // 邮件地址仍交给浏览器默认处理，不经过外部 http(s) 校验。
          if (/^mailto:[^\s<>"']+@[^\s<>"']+$/i.test(rawHref)) {
            return <a href={rawHref}>{children}</a>
          }
          const url = externalHttpUrl(rawHref)
          if (!url) return <span title="此链接不是有效的 http(s) 地址">{children}</span>
          return (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              title={WEB_MODE ? '在新标签页打开' : '在系统浏览器打开'}
              onClick={(event) => {
                event.preventDefault()
                void api
                  .openExternal(url)
                  .then((ok) => {
                    if (!ok) {
                      useStore
                        .getState()
                        .notice(WEB_MODE ? '无法打开链接，请检查浏览器是否拦截新标签页' : '无法在系统浏览器打开链接', 'warn')
                    }
                  })
                  .catch(() => {
                    useStore
                      .getState()
                      .notice(WEB_MODE ? '无法打开链接，请检查浏览器是否拦截新标签页' : '无法在系统浏览器打开链接', 'warn')
                  })
              }}
            >
              {children}
            </a>
          )
        },
        code({ className, children, ...props }) {
          const match = /language-(\w+)/.exec(className ?? '')
          const raw = String(children)
          const isBlock = match || raw.includes('\n')
          if (!isBlock) {
            return <code {...props}>{children}</code>
          }
          // lidow/tool 是工具块语言名，highlight.js 不认识；未知语言一律按纯文本渲染，
          // 否则 hljs.highlight 抛 Unknown language，整棵 React 树会被卸载成白屏
          const lang = match?.[1]
          const known = !!lang && hljs.getLanguage(lang)
          let html = ''
          // 流式时每个片段都高亮整段代码太贵（长输出会顶满主线程），收尾后再高亮
          if (!streaming && known) {
            try {
              html = hljs.highlight(raw, { language: lang, ignoreIllegals: true }).value
            } catch {
              html = ''
            }
          }
          // react-markdown 已为围栏生成 pre，重复包裹会让收尾时内边距和高度跳变。
          return html ? (
            <code dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            <code>{children}</code>
          )
        }
      }}
    >
      {text}
    </ReactMarkdown>
  )
})

/** 正文渲染：工具调用块由下方 ToolCard 表达，这里只渲染清理后的 markdown */
const TurnBody = memo(function TurnBody({ text }: { text: string }): React.JSX.Element {
  return (
    <div className="markdown-body">
      <MarkdownContent text={text} />
    </div>
  )
})

/** 可折叠处理过程（思考）：默认只露一行摘要，展开才显示完整推理（Qoder 同款活动流） */
function ThinkingBlock({
  text,
  streaming
}: {
  text: string
  streaming: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  if (!text) return <></>
  // 只取开头 160 字符做预览：思考文本可达上万字，整段 replace 会在每个 think 片段重算
  const preview = text.slice(0, 160).replace(/\s+/g, ' ').trim().slice(0, 72)
  return (
    <div
      className="overflow-hidden rounded-[var(--r-lg)]"
      style={{ border: '1px solid var(--border)', background: 'var(--surface)' }}
    >
      <button
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] transition-colors duration-[130ms] hover:bg-[var(--bg-hover)]"
        style={{ color: 'var(--text-dim)' }}
        onClick={() => setOpen((v) => !v)}
      >
        <span
          className="shrink-0"
          style={{ color: streaming ? 'var(--accent)' : 'var(--text-hint)' }}
        >
          <IconSpark size={13} />
        </span>
        <span className="shrink-0 font-medium">{streaming ? '思考中' : '已处理'}</span>
        {streaming && (
          <span
            className="anim-breathe h-1 w-1 shrink-0 rounded-full"
            style={{ background: 'var(--accent)' }}
          />
        )}
        {!open && preview ? (
          <span
            className="min-w-0 flex-1 truncate text-[11px]"
            style={{ color: 'var(--text-hint)' }}
          >
            · {preview}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        <IconChevronRight
          size={12}
          className={`shrink-0 transition-transform duration-[200ms] ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {open && (
        <div
          className="max-h-72 overflow-y-auto border-t px-3.5 py-3 text-[12px] leading-[1.7] whitespace-pre-wrap"
          style={{
            borderColor: 'var(--border-soft)',
            color: 'var(--text-dim)',
            background: 'var(--surface-sunken)'
          }}
        >
          {text}
        </div>
      )}
    </div>
  )
}

/** 一轮工具调用聚合：执行中显示计时并自动展开；结束后折叠为「执行工具 N 次」 */
function ToolGroup({
  results,
  running = false,
  startedAt
}: {
  results: ToolResult[]
  running?: boolean
  startedAt?: number
}): React.JSX.Element {
  const [open, setOpen] = useState(running)
  const [now, setNow] = useState(Date.now())
  const failed = results.filter((r) => !r.ok).length
  useEffect(() => {
    // 执行中自动展开看进度；结束后收起，但失败时保持展开避免错误被藏起来
    setOpen(running || failed > 0)
  }, [running, failed])
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running])
  const secs = running && startedAt ? Math.max(0, Math.round((now - startedAt) / 1000)) : 0
  const labels = [...new Set(results.map((r) => toolLabel(r.name)))].slice(0, 4)
  return (
    <div
      className="overflow-hidden rounded-[var(--r-lg)]"
      style={{ border: '1px solid var(--border)', background: 'var(--surface)' }}
    >
      <button
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] transition-colors duration-[130ms] hover:bg-[var(--bg-hover)]"
        onClick={() => setOpen((v) => !v)}
      >
        {running ? (
          <span
            className="anim-breathe h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: 'var(--accent)' }}
          />
        ) : (
          <span
            className="shrink-0"
            style={{ color: failed > 0 ? 'var(--danger)' : 'var(--success)' }}
          >
            {failed > 0 ? <IconClose size={10} /> : <IconCheck size={11} />}
          </span>
        )}
        <span className="shrink-0 font-medium" style={{ color: 'var(--text)' }}>
          {running ? `正在执行中 · ${secs}s` : `执行工具 ${results.length} 次`}
        </span>
        {labels.length > 0 ? (
          <span
            className="min-w-0 flex-1 truncate text-[11px]"
            style={{ color: 'var(--text-hint)' }}
          >
            {labels.join('、')}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        {!running && failed > 0 && (
          <span className="shrink-0 text-[10.5px]" style={{ color: 'var(--danger)' }}>
            {failed} 失败
          </span>
        )}
        <IconChevronRight
          size={12}
          className={`shrink-0 transition-transform duration-[200ms] ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {open && (
        <div
          className="anim-fade flex flex-col gap-1 border-t px-2 py-2"
          style={{ borderColor: 'var(--border-soft)' }}
        >
          {results.map((r) => (
            <ToolCard key={r.callId} result={r} flat />
          ))}
        </div>
      )}
    </div>
  )
}

/** 收集本轮 diff：同一文件多次编辑取最后一次，供右栏审阅展示 */
function diffFiles(results: ToolResult[]): ReviewFile[] {
  const byPath = new Map<string, ReviewFile>()
  for (const r of results) {
    if (!r.ok || r.display?.kind !== 'diff') continue
    let add = 0
    let del = 0
    for (const line of r.display.patch.split('\n')) {
      if (line.startsWith('+++') || line.startsWith('---')) continue
      if (line.startsWith('+')) add++
      else if (line.startsWith('-')) del++
    }
    byPath.set(r.display.path, { path: r.display.path, patch: r.display.patch, add, del })
  }
  return [...byPath.values()]
}

function ChangeCard({
  results,
  running
}: {
  results: ToolResult[]
  running: boolean
}): React.JSX.Element | null {
  const files = diffFiles(results)
  if (files.length === 0) return null
  const stats = {
    files: files.length,
    add: files.reduce((n, f) => n + f.add, 0),
    del: files.reduce((n, f) => n + f.del, 0)
  }
  return (
    <button
      className="flex items-center gap-2 self-start rounded-[var(--r-lg)] px-3 py-2 text-[12px] transition-colors duration-[110ms] hover:bg-[var(--bg-hover)]"
      style={{
        border: '1px solid var(--border)',
        background: 'var(--surface)',
        color: 'var(--text-dim)'
      }}
      title="在右侧审阅变更"
      onClick={() => useStore.getState().openReview(files)}
    >
      {running ? (
        <span
          className="anim-breathe h-1.5 w-1.5 shrink-0 rounded-full"
          style={{ background: 'var(--accent)' }}
        />
      ) : (
        <span className="shrink-0" style={{ color: 'var(--text-hint)' }}>
          <IconDiff size={13} />
        </span>
      )}
      <span>
        <span style={{ color: 'var(--text)', fontWeight: 500 }}>{stats.files}</span> 个文件已修改
      </span>
      {stats.add > 0 && <span style={{ color: 'var(--success)' }}>+{stats.add}</span>}
      {stats.del > 0 && <span style={{ color: 'var(--danger)' }}>−{stats.del}</span>}
      <IconChevronRight size={12} className="shrink-0" />
    </button>
  )
}

/** 任务进行中的常驻状态行：整个任务期间只切换文案，不整块卸载（避免闪空） */
function DeepSearching({ label = '深度求索中' }: { label?: string }): React.JSX.Element {
  return (
    <span className="anim-fade flex items-center gap-1.5" style={{ color: 'var(--accent)' }}>
      <IconWhale size={16} />
      <span className="text-[12.5px] font-medium tracking-tight">{label}</span>
      <span className="pending-dots">
        <span />
        <span />
        <span />
      </span>
    </span>
  )
}

/**
 * 常驻任务状态：等待首包 / 思考 / 生成 / 工具执行 / 发送间隔。
 * 之前只有「流式中」才渲染，工具轮和轮次间隙整块消失，看起来像闪屏。
 */
function TaskStatusRow({
  sessionId,
  toolRunning
}: {
  sessionId: string
  toolRunning: boolean
}): React.JSX.Element | null {
  const streaming = useStore((s) => Boolean(s.streamingText))
  const thinking = useStore((s) => Boolean(s.thinkingText))
  const tps = useStore((s) => s.streamingTps)
  const loopRunning = useStore((s) => (sessionId ? s.runningSessionIds.includes(sessionId) : false))
  const sendWaiting = useStore((s) => (sessionId ? s.sendWaiting.includes(sessionId) : false))
  const pending = useStore((s) => Boolean(sessionId) && s.pendingReplySessionId === sessionId)
  const busy = Boolean(sessionId) && (loopRunning || streaming || thinking || pending || toolRunning)
  if (!busy) return null
  let label = '深度求索中'
  if (toolRunning) label = '执行工具中'
  else if (streaming) label = tps > 0 ? `生成中 · ${Math.round(tps)} tok/s` : '生成中'
  else if (thinking) label = '思考中'
  else if (sendWaiting) label = '等待发送间隔 · 工具结果稍后自动发送'
  return (
    <div className="anim-fade flex items-center self-start py-0.5">
      <DeepSearching label={label} />
    </div>
  )
}

/**
 * 轮次正文清理结果缓存：会话刷新只重建变化的轮次（store 的 mergeTurns 会复用旧对象），
 * 未变化的轮次命中 WeakMap 后不必重复跑 strip 正则。
 */
const visibleTextCache = new WeakMap<ChatTurn, string>()
function visibleTextOf(turn: ChatTurn): string {
  let text = visibleTextCache.get(turn)
  if (text === undefined) {
    // 渲染、去重与复制共用同一份正文，不能 trim 掉首行代码缩进。
    text = stripCitationMarkers(stripToolArtifacts(turn.text))
    visibleTextCache.set(turn, text)
  }
  return text
}
const normKeyCache = new WeakMap<ChatTurn, string>()

/** 旧数据/旧捕获通道可能把同一回答写入多轮：仅显示层去重，保留更完整的一条 */
function dedupeAssistantTurns(list: ChatTurn[]): ChatTurn[] {
  const norm = (text: string): string =>
    text
      .replace(/\s+/g, '')
      .replace(/[*_`#>~|:：\-—，。；、,.;!?！？"'“”‘’（）()【】<>《》]/g, '')
  // 显示层会剥掉工具块；去重也必须按“用户实际看到的正文”比较，
  // 否则一段工具残留 + 相同说明会在最终答案后面再冒出一条。
  const visibleOf = (t: ChatTurn): string =>
    t.role === 'assistant' ? visibleTextOf(t) : t.text.trim()
  // 每轮正文可能很长：归一化结果按轮次缓存，避免内层循环反复处理同一段文本
  const keyOf = (t: ChatTurn): string => {
    let key = normKeyCache.get(t)
    if (key === undefined) {
      key = norm(visibleOf(t) || t.text)
      normKeyCache.set(t, key)
    }
    return key
  }
  const isInitAck = (text: string): boolean => /^初始化成功/.test(text.replace(/\s+/g, ''))
  const out: ChatTurn[] = []
  let groupStart = 0
  for (const turn of list) {
    if (turn.role !== 'assistant') {
      out.push(turn)
      groupStart = out.length
      continue
    }
    // 带真实工具结果的轮次必须保留（工具组/执行结果不能丢）
    if ((turn.toolResults?.length ?? 0) > 0) {
      out.push(turn)
      continue
    }
    const key = keyOf(turn)
    if (!key) {
      out.push(turn)
      continue
    }
    let duplicateOf = -1
    let initAckDup = false
    for (let j = out.length - 1; j >= groupStart; j--) {
      const prev = out[j]
      if (!prev || prev.role !== 'assistant') continue
      const prevKey = keyOf(prev)
      if (!prevKey) continue
      // 工具轮不可替换，但其中的一小段说明也不能吞掉更长的最终答复。
      if (prev.toolResults?.length && key.length > prevKey.length) continue
      // 初始化回复可能被抓成一条残缺、一条完整；只保留更完整的那条
      if (isInitAck(turn.text) && isInitAck(prev.text)) {
        duplicateOf = j
        initAckDup = true
        break
      }
      // 同一轮里常见的「半截回答 + 完整回答」：短文本是长文本的前缀子串。
      // 下限放到 8 个字符，否则「已完成。文件：`lidow-tool」这种短残片达不到
      // 30 字阈值，会在界面上和完整回答并排显示两条。
      const shorter = Math.min(prevKey.length, key.length)
      const related =
        prevKey === key ||
        (shorter >= 8 && (prevKey.includes(key) || key.includes(prevKey)))
      if (related) {
        duplicateOf = j
        break
      }
    }
    if (duplicateOf < 0) {
      out.push(turn)
      continue
    }
    const prev = out[duplicateOf]!
    // 前一条是工具轮：保留它（含 toolResults），只丢掉重复的当前残片
    if ((prev.toolResults?.length ?? 0) > 0) continue
    const prevThink = (prev.think ?? '').trim()
    const nextThink = (turn.think ?? '').trim()
    // 初始化确认只保留最长的一条；普通重复回复保留文本/处理步骤更完整的
    if (initAckDup) {
      if (key.length > keyOf(prev).length) out[duplicateOf] = turn
    } else if (
      key.length > keyOf(prev).length ||
      nextThink.length > prevThink.length
    ) {
      out[duplicateOf] = { ...turn, think: nextThink ? turn.think : prev.think }
    }
  }
  return out
}

function ActionButton({
  title,
  onClick,
  active,
  children
}: {
  title: string
  onClick: () => void
  active?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className="flex h-6 w-6 items-center justify-center rounded-[var(--r-sm)] transition-colors duration-[120ms] hover:bg-[var(--bg-hover)]"
      style={{ color: active ? 'var(--accent)' : 'var(--text-hint)' }}
    >
      {children}
    </button>
  )
}

const STREAM_WINDOW_CHARS = 12_000

type StreamBlock = { offset: number; text: string; code?: boolean }

/** 以清理后的绝对位置标识段落，窗口左移或出现同文段落都不会让后续节点换位。 */
function streamingBlocks(raw: string): StreamBlock[] {
  const text = stripCitationMarkers(stripToolArtifacts(raw))
  let start = Math.max(0, text.length - STREAM_WINDOW_CHARS)
  if (start && /[\uDC00-\uDFFF]/.test(text[start]!)) start++
  const blocks: StreamBlock[] = []
  if (start) blocks.push({ offset: -1, text: '…（前文较长，仅显示最新内容）' })

  const prose = (from: number, end: number): void => {
    if (end <= from) return
    // 窗口可能只剩段间分隔符中的一个换行；下一段的 key 仍从真实段首算起。
    let offset = from + (/^(?:[ \t]*\r?\n)+/.exec(text.slice(from, end))?.[0].length ?? 0)
    const flush = (until: number): void => {
      const part = text.slice(offset, until)
      if (!part.trim()) return
      const prev = blocks.at(-1)
      // 列表、引用、表格和缩进代码等可能跨越空行。
      if (prev && !prev.code && prev.offset >= from && /^(?: {4}| {0,3}\t|\s*(?:(?:[-*+]|\d+[.)])(?:\s|$)|>|\$\$|\|))/.test(part)) {
        prev.text = text.slice(prev.offset, until)
      } else {
        blocks.push({ offset, text: part })
      }
    }
    for (const gap of text.slice(from, end).matchAll(/\r?\n(?:[ \t]*\r?\n)+/g)) {
      flush(from + gap.index)
      offset = from + gap.index + gap[0].length
    }
    flush(end)
  }

  // 先认出围栏再截取，防止代码开头滚出窗口时把内容当作标题、链接等。流式代码不高亮。
  let cursor = start
  for (const fence of codeFences(text)) {
    if (fence.end <= start) continue
    prose(cursor, fence.start)
    const bodyStart = Math.max(start, fence.body)
    const body = text.slice(bodyStart, fence.bodyEnd)
    if (body && fence.quote) {
      // 保留引用容器，窗口从代码中间开始时补齐首行缺失的引用前缀。
      const header = text.slice(fence.start, fence.body)
      const prefix = text[bodyStart - 1] === '\n' ? '' : `${fence.quote} `
      blocks.push({ offset: fence.start, text: header + prefix + body })
    } else if (body) {
      // 与 Markdown 一样只剥掉开栏行的缩进。窗口第一行可能只是长行的后半截。
      const code = fence.indent
        ? body.replace(/^ {1,3}/gm, (spaces, offset) =>
            offset === 0 && text[bodyStart - 1] !== '\n' ? spaces : spaces.slice(fence.indent)
          )
        : body
      blocks.push({ offset: fence.start, text: code, code: true })
    }
    cursor = fence.end
  }
  prose(cursor, text.length)
  return blocks
}

/**
 * 流式回复：和最终轮次共用 markdown 渲染，但按块增量更新。
 * 之前每 250ms 重解析整段（实测 24k 字符 ≈ 52ms/次）会明显卡顿；
 * 块级 memo 后每次只需要渲染最后一块，已输出部分不再重算。
 */
function StreamingReply(): React.JSX.Element | null {
  const text = useStore((s) => s.streamingText)
  // 长输出时 markdown 解析降级为可中断更新：输入/滚动不被解析卡住
  const deferred = useDeferredValue(text)
  // 在延迟值变化后才处理窗口。输入或调度导致的中间渲染直接复用上一次的节点。
  const blocks = useMemo(
    () => streamingBlocks(deferred).map(({ offset, text, code }) =>
      code ? (
        <pre key={offset}><code>{text}</code></pre>
      ) : (
        <MarkdownContent key={offset} text={text} streaming />
      )
    ),
    [deferred]
  )
  if (!text) return null
  return (
    <div className="streaming-body flex flex-col gap-2">
      {blocks.length > 0 ? (
        <div className="markdown-body">{blocks}</div>
      ) : (
        /lidow/i.test(text) && (
          <div className="text-[12px]" style={{ color: 'var(--text-hint)' }}>
            正在生成工具调用…
          </div>
        )
      )}
    </div>
  )
}

function LiveThinkingPanel({ streaming }: { streaming: boolean }): React.JSX.Element {
  const text = useStore((s) => s.thinkingText)
  return <ThinkingBlock text={text} streaming={streaming} />
}

/**
 * 单轮消息。memo + store 的 mergeTurns（复用未变化的 turn 对象）配合：
 * 会话刷新时只有真正变化的那一轮会重新渲染，长会话/工具轮不再整列表重绘。
 */
const TurnItem = memo(function TurnItem({
  turn,
  showActions,
  showAssistantActions,
  onEditUser
}: {
  turn: ChatTurn
  showActions?: boolean
  /** 助手操作栏只在整个任务结束后显示一次，工具中间轮次不再重复 */
  showAssistantActions?: boolean
  onEditUser?: (text: string, turnId: string) => void
}): React.JSX.Element {
  const isUser = turn.role === 'user'
  const isSystem = turn.role === 'system'
  const [copied, setCopied] = useState(false)
  // 助手轮次里的工具调用块/复制下载残留不算正文；用户轮次保持原文
  const actionText = isUser ? turn.text : visibleTextOf(turn)

  const copy = (): void => {
    void api.copyText(actionText).then((ok) => {
      if (!ok) return
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    })
  }
  if (isSystem) {
    return (
      <div className="flex justify-center">
        <span className="badge" style={{ height: 'auto', padding: '4px 10px', fontSize: 11 }}>
          {turn.text}
        </span>
      </div>
    )
  }

  if (isUser) {
    return (
      <div className="group flex flex-col items-end">
        <div
          className="max-w-[78%] rounded-[var(--r-xl)] rounded-br-[6px] px-3.5 py-2.5 text-[13px] leading-[1.62]"
          style={{ background: 'var(--bubble-user-bg)', color: 'var(--text)' }}
        >
          <div className="whitespace-pre-wrap">{turn.text}</div>
          {turn.attachments?.length ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {turn.attachments.map((attachment, index) =>
                attachment.preview ? (
                  <img
                    key={`${attachment.path ?? attachment.name}-${index}`}
                    src={attachment.preview}
                    alt={attachment.name}
                    className="h-16 w-16 rounded-[8px] object-cover"
                    style={{ border: '1px solid color-mix(in srgb, var(--text) 18%, transparent)' }}
                  />
                ) : (
                  <span
                    key={`${attachment.path ?? attachment.name}-${index}`}
                    className="rounded-[8px] px-2 py-1 text-[11px]"
                    style={{ background: 'color-mix(in srgb, var(--text) 10%, transparent)' }}
                  >
                    {attachment.name}
                  </span>
                )
              )}
            </div>
          ) : null}
        </div>
        {showActions && (
          <div className="mt-1 flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
            <ActionButton title={copied ? '已复制' : '复制'} onClick={copy}>
              {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
            </ActionButton>
            {onEditUser && (
              <ActionButton title="修改并重新发送" onClick={() => onEditUser(turn.text, turn.id)}>
                <IconEdit size={13} />
              </ActionButton>
            )}
          </div>
        )}
      </div>
    )
  }

  // status=streaming 且已有工具 = 工具批次正在执行（转圈 + 计时）
  const toolRunning = turn.status === 'streaming' && (turn.toolResults?.length ?? 0) > 0
  // 工具调用块 / 网页复制下载残留不算给用户看的正文；否则会多出一整行空白操作栏
  const visibleText = visibleTextOf(turn)
  // 只有工具残留、没有可见正文/思考/工具结果的轮次直接不渲染，避免空白间距
  if (turn.text && !visibleText && !turn.think && (turn.toolResults?.length ?? 0) === 0) return <></>
  return (
    <div className="flex flex-col gap-2">
      {/* 处理过程默认折叠，只露摘要；历史轮次也保留可展开查看 */}
      {turn.think && <ThinkingBlock text={turn.think} streaming={false} />}
      {visibleText ? <TurnBody text={visibleText} /> : null}
      {turn.toolResults && turn.toolResults.length > 0 && (
        <ToolGroup results={turn.toolResults} running={toolRunning} startedAt={turn.ts} />
      )}
      {showAssistantActions && visibleText && turn.status !== 'streaming' && (
        <div className="mt-0.5 flex flex-wrap items-center gap-0.5">
          <ActionButton title={copied ? '已复制' : '复制'} onClick={copy}>
            {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
          </ActionButton>
        </div>
      )}
    </div>
  )
})

/** 首次使用引导：由 overlay 注入到 AI 网页里（见 preload/overlay.ts），此处不再实现 */

/**
 * 权限模式选择器（对齐 ZCode 四档）。
 * 语义差异直接影响工具是否停下来问你：
 *  plan → 编辑前先出计划；ask → 改文件/执行命令都问；
 *  autonomous → 只在有风险时问；full → 减少确认次数
 */
const PERMISSION_MODES = [
  { id: 'plan', label: '计划模式', desc: '编辑前先出计划', icon: IconBulb },
  { id: 'ask', label: '变更前确认', desc: '改文件前先问我', icon: IconHand },
  { id: 'autonomous', label: '自主模式', desc: '在有风险时询问', icon: IconShield },
  { id: 'full', label: '完全访问', desc: '减少确认次数', icon: IconEye }
] as const

function PermissionPicker(): React.JSX.Element {
  const settings = useStore((s) => s.settings)
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const cur = PERMISSION_MODES.find((m) => m.id === settings.permissionMode) ?? PERMISSION_MODES[2]

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  return (
    <div ref={boxRef} className="relative">
      <button className="composer-chip" title="权限模式" onClick={() => setOpen((v) => !v)}>
        <cur.icon size={12} /> {cur.label}
        <IconChevronDown
          size={10}
          className={`transition-transform duration-[150ms] ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
        <div
          className="anim-pop absolute bottom-[calc(100%+6px)] left-0 z-50 w-[240px] overflow-hidden rounded-[var(--r-lg)] p-1"
          style={{
            background: 'var(--surface-raised)',
            border: '1px solid var(--border)',
            boxShadow: 'var(--shadow-lg)'
          }}
        >
          {PERMISSION_MODES.map((m) => {
            const active = m.id === settings.permissionMode
            return (
              <button
                key={m.id}
                className={`flex w-full items-start gap-2.5 rounded-[var(--r-sm)] px-2 py-2 text-left transition-colors duration-[100ms] ${
                  active ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
                }`}
                onClick={() => {
                  setOpen(false)
                  void api
                    .updateSettings({ permissionMode: m.id })
                    .then((next) => useStore.setState({ settings: next }))
                    .catch(() =>
                      useStore.getState().notice('切换权限模式失败', 'warn')
                    )
                }}
              >
                <span
                  className="mt-[2px] shrink-0"
                  style={{ color: active ? 'var(--accent)' : 'var(--text-hint)' }}
                >
                  <m.icon size={14} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] font-medium">{m.label}</span>
                  <span className="block text-[11px]" style={{ color: 'var(--text-hint)' }}>
                    {m.desc}
                  </span>
                </span>
                {active && (
                  <span className="mt-[3px] shrink-0" style={{ color: 'var(--accent)' }}>
                    <IconCheck size={12} />
                  </span>
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function UploadTile({
  name,
  preview,
  progress
}: {
  name: string
  preview?: string
  progress: number
}): React.JSX.Element {
  const pct = Math.max(0, Math.min(100, Math.round(progress)))
  const radius = 20
  const circumference = 2 * Math.PI * radius
  return (
    <div
      className="relative h-12 w-12 overflow-hidden rounded-[10px]"
      style={{ border: '1px solid var(--border-strong)', background: 'var(--surface-sunken)' }}
      title={`${name}（上传中 ${pct}%）`}
    >
      {preview ? (
        <img src={preview} alt={name} className="h-full w-full object-cover" />
      ) : (
        <span
          className="flex h-full w-full items-center justify-center"
          style={{ color: 'var(--text-hint)' }}
        >
          <IconFile size={16} />
        </span>
      )}
      <span
        className="absolute inset-0 flex items-center justify-center"
        style={{ background: preview ? 'rgba(0,0,0,.32)' : 'rgba(255,255,255,.55)' }}
      >
        <svg viewBox="0 0 48 48" className="absolute inset-0 h-full w-full -rotate-90">
          <circle
            cx="24"
            cy="24"
            r={radius}
            fill="none"
            stroke={preview ? 'rgba(255,255,255,.35)' : 'var(--border-strong)'}
            strokeWidth="3"
          />
          <circle
            cx="24"
            cy="24"
            r={radius}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="3"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - pct / 100)}
          />
        </svg>
        <span
          className="relative text-[10px] font-semibold tabular-nums"
          style={{
            color: preview ? '#fff' : 'var(--text)',
            textShadow: preview ? '0 1px 2px rgba(0,0,0,.45)' : 'none'
          }}
        >
          {pct}%
        </span>
      </span>
    </div>
  )
}

/** 输入草稿、拖动输入框时连列表都不必遍历；新快照仍由 TurnItem 按行更新。 */
const TurnHistory = memo(function TurnHistory({
  turns,
  showActions,
  assistantActionIds,
  onEditUser
}: {
  turns: ChatTurn[]
  showActions: boolean
  assistantActionIds: ReadonlySet<string>
  onEditUser: (text: string, turnId: string) => void
}) {
  return turns.map((turn) => (
    <div key={turn.id} className="turn-row">
      <TurnItem
        turn={turn}
        showActions={showActions}
        showAssistantActions={showActions && assistantActionIds.has(turn.id)}
        onEditUser={onEditUser}
      />
    </div>
  ))
})

export function ChatPanel({ mode = 'pure' }: { mode?: 'pure' | 'workbench' }): React.JSX.Element {
  const activeSession = useStore((s) => s.activeSession)
  const pendingReplySessionId = useStore((s) => s.pendingReplySessionId)
  // 只订阅布尔值：完整流式文本交给 StreamingReply / LiveThinkingPanel 自己渲染，
  // 否则每个片段都会重渲染整棵对话树，网页长输出时界面明显卡顿。
  const hasStreaming = useStore((s) => Boolean(s.streamingText))
  const hasThinking = useStore((s) => Boolean(s.thinkingText))
  const sendPrompt = useStore((s) => s.sendPrompt)
  const stop = useStore((s) => s.stop)
  const confirmRequest = useStore((s) => s.confirmRequest)
  const answerConfirm = useStore((s) => s.answerConfirm)
  const plan = useStore((s) => s.plan)
  const sessions = useStore((s) => s.sessions)
  const quickCmds = useStore((s) => s.quickCmds)
  const [input, setInput] = useState('')
  const [models, setModels] = useState<ModelPickerInfo | null>(null)
  const [modelOpen, setModelOpen] = useState(false)
  const [modelMenuPos, setModelMenuPos] = useState<{ bottom: number; right: number } | null>(null)
  const modelRef = useRef<HTMLDivElement | null>(null)
  const modelMenuRef = useRef<HTMLDivElement | null>(null)
  const [editingTurnId, setEditingTurnId] = useState<string | null>(null)
  const [composerHeight, setComposerHeight] = useState(0)
  const resizeStart = useRef<{ y: number; h: number } | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const [pendingAttachments, setPendingAttachments] = useState<
    Record<
      string,
      { key: string; name: string; preview?: string; uploading?: boolean; progress?: number }[]
    >
  >({})
  const attachments = activeSession?.id ? (pendingAttachments[activeSession.id] ?? []) : []
  const clearAttachments = (sessionId: string): void => {
    setPendingAttachments((prev) => (prev[sessionId]?.length ? { ...prev, [sessionId]: [] } : prev))
  }
  const uploadTimers = useRef<Record<string, number>>({})
  useEffect(
    () => () => {
      Object.values(uploadTimers.current).forEach((t) => window.clearInterval(t))
    },
    []
  )
  // 图片注入网页后平台还要上传：这里用进度环给出即时反馈（豆包同款观感）
  const startUpload = (sessionId: string): void => {
    const key = `upload-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const startedAt = Date.now()
    setPendingAttachments((prev) => ({
      ...prev,
      [sessionId]: [
        ...(prev[sessionId] ?? []),
        { key, name: '图片上传中…', uploading: true, progress: 0 }
      ]
    }))
    const timer = window.setInterval(() => {
      setPendingAttachments((prev) => {
        const list = prev[sessionId]
        if (!list) return prev
        return {
          ...prev,
          [sessionId]: list.map((a) =>
            a.key === key && a.uploading
              ? { ...a, progress: Math.min(90, (a.progress ?? 0) + 6) }
              : a
          )
        }
      })
    }, 120)
    uploadTimers.current[key] = timer
    const stopTimer = (): void => {
      window.clearInterval(timer)
      delete uploadTimers.current[key]
    }
    const dropPlaceholder = (): void => {
      setPendingAttachments((prev) => ({
        ...prev,
        [sessionId]: (prev[sessionId] ?? []).filter((a) => a.key !== key)
      }))
    }
    void api
      .uploadWebFile(sessionId)
      .then((r) => {
        if (r.canceled) {
          stopTimer()
          dropPlaceholder()
          return
        }
        if (!r.ok) {
          stopTimer()
          dropPlaceholder()
          useStore.getState().notice(r.message ?? '文件附加失败', 'warn')
          return
        }
        stopTimer()
        const first = r.files?.[0]
        // 至少让进度环可见一小段时间，避免一闪而过。注入完成后立即显示真实缩略图，
        // 平台侧上传还没结束时用户也能看到图片 + 转圈，而不是干等。
        const wait = Math.max(0, 650 - (Date.now() - startedAt))
        window.setTimeout(() => {
          setPendingAttachments((prev) => ({
            ...prev,
            [sessionId]: (prev[sessionId] ?? []).map((a) =>
              a.key === key
                ? {
                    ...a,
                    name: first?.name ?? a.name,
                    preview: first?.preview ?? a.preview,
                    progress: 92
                  }
                : a
            )
          }))
          window.setTimeout(() => {
            setPendingAttachments((prev) => ({
              ...prev,
              [sessionId]: (prev[sessionId] ?? []).map((a) =>
                a.key === key ? { ...a, progress: 100 } : a
              )
            }))
            window.setTimeout(() => {
              setPendingAttachments((prev) => ({
                ...prev,
                [sessionId]: [
                  ...(prev[sessionId] ?? []).filter((a) => a.key !== key),
                  ...(r.files ?? []).map((f) => ({
                    key: f.path,
                    name: f.name,
                    preview: f.preview
                  }))
                ]
              }))
            }, 350)
          }, 400)
        }, wait)
      })
      .catch((e) => {
        stopTimer()
        dropPlaceholder()
        useStore
          .getState()
          .notice(`上传失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      })
  }
  const removeAttachment = (
    sessionId: string,
    a: { key: string; name: string; uploading?: boolean }
  ): void => {
    setPendingAttachments((prev) => ({
      ...prev,
      [sessionId]: (prev[sessionId] ?? []).filter((x) => x.key !== a.key)
    }))
    // 同步移除网页输入区里的附件；上传中的先不动，等它完成后再显示删除按钮
    if (!WEB_MODE && !a.uploading) void api.removeWebAttachment(sessionId, a.name)
  }
  const [slashOpen, setSlashOpen] = useState(false)
  const [slashIndex, setSlashIndex] = useState(0)
  const slashSelectedRef = useRef<HTMLButtonElement | null>(null)
  const projectId = useStore((s) => s.activeProjectId)
  const project = useActiveProject()
  const providers = useStore((s) => s.providers)
  const toggleState = useStore((s) => s.toggleState)
  const toggleReady = toggleState.sessionId === activeSession?.id
  const providerActions = activeSession
    ? (providers.find((p) => p.id === activeSession.providerId)?.adapter?.composerActions ?? [])
    : []
  const thinkAction =
    providerActions.find((a) => a.label === '深度思考') ??
    providerActions.find((a) => a.label === '思考')
  const hasThinkToggle = Boolean(thinkAction)
  const thinkLabel = thinkAction?.label ?? '深度思考'
  const hasSearchToggle = providerActions.some((a) => a.label === '智能搜索')
  const auxPanel = useStore((s) => s.auxPanel)
  const [skills, setSkills] = useState<SkillMeta[]>([])
  const [initOpen, setInitOpen] = useState(false)
  const [initPicking, setInitPicking] = useState(false)
  const [initStarting, setInitStarting] = useState(false)
  const [initName, setInitName] = useState('')
  const [previewImage, setPreviewImage] = useState<{
    src: string
    name: string
    path?: string
  } | null>(null)
  const [initTick, setInitTick] = useState(0)

  // 打开斜杠菜单时重新扫描技能/快捷指令：新装的技能和刚保存的指令不需要重启软件
  useEffect(() => {
    if (!slashOpen) return
    void api
      .listSkills()
      .then(setSkills)
      .catch(() => setSkills([]))
    void api
      .listQuickCommands()
      .then((c) => useStore.setState({ quickCmds: c }))
      .catch(() => undefined)
  }, [slashOpen, projectId])
  const scrollRef = useRef<HTMLDivElement>(null)
  /** 用户是否停留在底部（用滚动事件维护；更新后再算会因单次增长过大永久失效） */
  const stickRef = useRef(true)
  /** 只忽略程序化贴底的实际落点，不屏蔽同帧内用户的上翻。 */
  const autoScrollRef = useRef<number | null>(null)
  /** 不在底部时露出「回到最新」按钮 */
  const [atBottom, setAtBottom] = useState(true)

  const scrollToBottom = useCallback((force = false): void => {
    const el = scrollRef.current
    if (!el) return
    if (!force && !stickRef.current) return
    el.scrollTop = el.scrollHeight
    autoScrollRef.current = el.scrollTop
    stickRef.current = true
    setAtBottom(true)
  }, [])

  // DSH 插件经 uiInput.set 下发的输入框内容
  useEffect(() => {
    return api.onEvent((e) => {
      if (e.type === 'ui-input') setInput(e.text)
    })
  }, [])

  // 读取当前网页的模型菜单（Gemini/Claude 等）；页面还在加载时重试几次
  useEffect(() => {
    setModels(null)
    setModelOpen(false)
    const sid = activeSession?.id
    if (!sid || mode !== 'pure') return
    let alive = true
    let attempts = 0
    const load = (): void => {
      void api
        .getModels(sid)
        .then((info) => {
          if (!alive) return
          if (info.options.length > 0) {
            setModels(info)
            return
          }
          attempts += 1
          if (attempts < 4) window.setTimeout(load, 1500)
        })
        .catch(() => undefined)
    }
    load()
    return () => {
      alive = false
    }
  }, [activeSession?.id, mode])

  useEffect(() => {
    if (!modelOpen) return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node
      if (modelRef.current?.contains(target)) return
      if (modelMenuRef.current?.contains(target)) return
      setModelOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [modelOpen])

  const openModelMenu = (): void => {
    const rect = modelRef.current?.getBoundingClientRect()
    if (rect) {
      // 桌宠是 z-70 且盖在纯模式面板之上，模型菜单必须用 fixed + 更高层级
      // （或 portal）才不会被鲸鱼娘挡住；这里用 body portal + z-100。
      setModelMenuPos({ bottom: window.innerHeight - rect.top + 8, right: window.innerWidth - rect.right })
    }
    setModelOpen((v) => !v)
  }

  const chooseModel = async (label: string): Promise<void> => {
    if (!activeSession) return
    setModelOpen(false)
    const r = await api.selectModel(activeSession.id, label)
    if (!r.ok) {
      useStore.getState().notice(`切换模型失败：${r.error ?? '未知错误'}`, 'warn')
      return
    }
    const info = await api.getModels(activeSession.id).catch(() => null)
    if (info && info.options.length > 0) {
      setModels(info)
      return
    }
    const nextLabel = r.label ?? label
    setModels((m) =>
      m
        ? {
            ...m,
            current: nextLabel,
            options: m.options.map((o) => ({ ...o, selected: o.label === nextLabel }))
          }
        : m
    )
  }

  const allTurns = useMemo(() => activeSession?.turns ?? [], [activeSession?.turns])
  // workbench 模式只显示发生过工具调用的轮次——网页里已有完整对话，这里不重复
  const turns = useMemo(() => {
    const base =
      mode === 'workbench' ? allTurns.filter((t) => (t.toolResults?.length ?? 0) > 0) : allTurns
    return dedupeAssistantTurns(base)
  }, [allTurns, mode])
  // 初始化锁：系统提示词发出后，AI 首次回复前禁止发送。
  // 用初始化系统轮次 + 2 分钟窗口判断，页面重载/切换会话也能恢复锁定。
  const initPending = useMemo(() => {
    let idx = -1
    for (let i = allTurns.length - 1; i >= 0; i--) {
      const t = allTurns[i]!
      if (t.role === 'system' && (t.text || '').includes('[Lidow 初始化]')) {
        idx = i
        break
      }
    }
    if (idx < 0) return { busy: false, until: 0 }
    const initTurn = allTurns[idx]!
    // 必须等到 AI 明确回「初始化成功」；普通回复（例如误回的“测试”）不能解锁
    const replied = allTurns
      .slice(idx + 1)
      .some((t) => t.role === 'assistant' && /初始化成功|初始化完成/.test(t.text || ''))
    const until = (initTurn.ts ?? 0) + 60_000
    return { busy: !replied && Date.now() < until, until }
    // initTick 用于到期后重新计算
  }, [allTurns, initTick])
  useEffect(() => {
    if (!initPending.busy) return
    const timer = window.setTimeout(
      () => setInitTick((v) => v + 1),
      Math.max(200, initPending.until - Date.now() + 50)
    )
    return () => window.clearTimeout(timer)
  }, [initPending.busy, initPending.until])
  const initializing = initPending.busy || initStarting
  // 当前任务（最后一条用户消息之后）的全部工具结果：文件变更汇总用
  const taskChangeResults = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i]!.role === 'user') return turns.slice(i + 1).flatMap((t) => t.toolResults ?? [])
    }
    return turns.flatMap((t) => t.toolResults ?? [])
  }, [turns])
  const running = activeSession
    ? turns[turns.length - 1]?.status === 'streaming' || hasStreaming
    : false
  // 主进程循环状态贯穿整个任务：工具轮之间、重试等待、首包未到都不会闪回“发送”
  const loopRunning = useStore((s) =>
    Boolean(s.activeSession && s.runningSessionIds.includes(s.activeSession.id))
  )
  // 实时思考只在任务进行中显示：刚发出（最后一轮是用户）或正在生成/执行；
  // 任务结束后网页侧迟到的 think-chunk 不能再挂到最终答复下面。
  const liveThinking = Boolean(
    hasThinking &&
    activeSession &&
    (running ||
      pendingReplySessionId === activeSession.id ||
      turns[turns.length - 1]?.role === 'user')
  )
  // 工具批次执行中（turn.status=streaming 且已有结果）：停止按钮应中止工具而不是生成
  const lastTurn = turns[turns.length - 1]
  const toolRunning = Boolean(
    activeSession && lastTurn?.status === 'streaming' && (lastTurn.toolResults?.length ?? 0) > 0
  )
  // 忙碌 = 生成中/等待首包/思考中/工具执行中。此前只看 streamingText，
  // 思考阶段（或网页侧刚开始回复）发送键仍然可点，会重复发消息。
  const busy = Boolean(
    activeSession &&
      (loopRunning ||
        running ||
        toolRunning ||
        pendingReplySessionId === activeSession.id ||
        liveThinking)
  )
  // 一个任务可能包含多段助手回复（工具批次/中间说明）。操作栏只在任务最后
  // 一段有正文的回复后出现一次，避免截图中每隔一个工具组就重复一排按钮。
  const taskRunning = busy
  const assistantActionIds = useMemo(() => {
    const ids = new Set<string>()
    let group: ChatTurn[] = []
    const flush = (isLast: boolean): void => {
      let chosen = ''
      for (let i = group.length - 1; i >= 0; i--) {
        const t = group[i]
        if (t && t.role === 'assistant' && visibleTextOf(t)) {
          chosen = t.id
          break
        }
      }
      if (chosen && (!isLast || !taskRunning)) ids.add(chosen)
    }
    for (const t of turns) {
      if (t.role === 'user') {
        flush(false)
        group = [t]
      } else {
        group.push(t)
      }
    }
    flush(true)
    return ids
  }, [turns, taskRunning])

  // 滚屏跟随：记住用户是否停留在底部；流式/新消息时只在「原本就在底部」才跟随。
  // 旧实现把判定放在 DOM 增长之后，单次新增超过 120px 时会永远判为不在底部。
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onScroll = (): void => {
      const auto = autoScrollRef.current
      autoScrollRef.current = null
      if (el.scrollTop === auto) return
      const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120
      stickRef.current = near
      setAtBottom(near)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    scrollToBottom()
  }, [turns.length, hasStreaming, scrollToBottom])

  // markdown 收尾、工具卡折叠、图片加载都会改内容高度：
  // 跟随模式下一律重新贴底，避免原本在底部却被换行/折叠留在半空。
  const contentRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = contentRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (stickRef.current) scrollToBottom()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [scrollToBottom])

  // 切换会话：默认落在最新消息，不继承上一会话的滚动位置
  useEffect(() => {
    stickRef.current = true
    setAtBottom(true)
    scrollToBottom(true)
  }, [activeSession?.id, scrollToBottom])

  const preferredProviderId = (): string | undefined => {
    const st = useStore.getState()
    const tab = st.tabs.find((t) => t.id === st.activeTabId)
    return tab?.providerId ?? st.providers[0]?.id
  }

  const pickProjectDir = async (): Promise<void> => {
    if (initPicking) return
    setInitPicking(true)
    try {
      // 浏览器拿不到系统目录对话框：Web 版直接输入服务端容器内路径
      const dir = WEB_MODE
        ? window.prompt('容器内工作目录（例如 /workspace）', project?.root ?? '/workspace')
        : await api.pickDirectory()
      if (dir) await useStore.getState().openProject(dir)
    } catch (e) {
      useStore
        .getState()
        .notice(`选择目录失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setInitPicking(false)
    }
  }

  const finishInit = async (): Promise<void> => {
    if (!project || initStarting) return
    setInitStarting(true)
    try {
      const st = useStore.getState()
      let session = st.activeSession
      if (!session) {
        const pid = preferredProviderId()
        if (!pid) {
          useStore.getState().notice('请先选择一个 AI 平台', 'warn')
          return
        }
        await st.createSession(pid)
        session = useStore.getState().activeSession
      }
      if (!session) return

      const title = initName.trim().slice(0, 40)
      if (title) {
        await api.renameSession(session.id, title)
        useStore.setState((cur) => ({
          activeSession:
            cur.activeSession?.id === session.id
              ? { ...cur.activeSession, title, titleLocked: true }
              : cur.activeSession,
          sessions: cur.sessions.map((s) => (s.id === session.id ? { ...s, title } : s))
        }))
      }

      // 等 webview attach 并完成绑定：初始化提示词必须发进这条新对话
      const tabs = useStore.getState().tabs
      const tab =
        tabs.find((t) => t.sessionId === session.id) ??
        tabs.find((t) => t.providerId === session.providerId)
      if (tab) {
        const wcId = webviewWcId(tab.id)
        if (wcId <= 0) await waitWebviewWcId(tab.id, 60)
      }

      setInitOpen(false)
      useStore.getState().notice('正在初始化网页会话…')
      const ok = await api.startProjectSession(session.id)
      if (!ok) {
        useStore.getState().notice('网页还没准备好，初始化未完成：可稍后在网页模式重试', 'warn')
        return
      }
      window.setTimeout(() => document.querySelector<HTMLTextAreaElement>('textarea')?.focus(), 60)
    } catch (e) {
      useStore
        .getState()
        .notice(`初始化失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setInitStarting(false)
    }
  }

  const startComposerResize = (e: React.PointerEvent<HTMLDivElement>): void => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    resizeStart.current = {
      y: e.clientY,
      h: inputRef.current?.getBoundingClientRect().height ?? 46
    }
  }
  const moveComposerResize = (e: React.PointerEvent<HTMLDivElement>): void => {
    const start = resizeStart.current
    if (!start) return
    const max = Math.max(160, Math.round(window.innerHeight * 0.5))
    setComposerHeight(Math.min(max, Math.max(46, start.h + (start.y - e.clientY))))
  }
  const endComposerResize = (e: React.PointerEvent<HTMLDivElement>): void => {
    resizeStart.current = null
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
  }

  const startEdit = useCallback((text: string, turnId: string): void => {
    setInput(text)
    setEditingTurnId(turnId)
    requestAnimationFrame(() => {
      const el = inputRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(text.length, text.length)
    })
  }, [])

  useEffect(() => {
    setEditingTurnId(null)
  }, [activeSession?.id])

  const submit = async (): Promise<void> => {
    if (!canSubmitPrompt(input, attachments, busy, initializing)) return
    const text = input.trim()
    // 快捷指令模板里的占位符没填就发送，AI 收到的是一句带 {{input}} 的指令
    if (text.includes('{{input}}')) {
      useStore.getState().notice('请先把 {{input}} 替换为具体内容再发送', 'warn')
      return
    }
    setInput('')
    setEditingTurnId(null)
    setSlashOpen(false)
    const session = activeSession
    const sentAttachments: ChatAttachment[] = attachments.map((a) => ({
      name: a.name,
      path: a.key,
      preview: a.preview
    }))
    // 只在发送目标的输入框仍为空时还原原始草稿，不覆盖迟到期间的新输入。
    let draftSessionId = session?.id
    const guarded = async (run: () => Promise<void>): Promise<void> => {
      try {
        await run()
      } catch (e) {
        if (useStore.getState().activeSession?.id === draftSessionId) setInput((draft) => draft || input)
        useStore
          .getState()
          .notice(`发送失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      }
    }
    if (text === '/new') {
      const providerId = session?.providerId ?? preferredProviderId()
      if (providerId) await useStore.getState().createSession(providerId)
      return
    }
    if (!session) {
      const providerId = preferredProviderId()
      if (!providerId) {
        useStore.getState().notice('请先在「工作台」选择一个 AI 平台', 'warn')
        setInput(text)
        return
      }
      await guarded(async () => {
        const created = await useStore.getState().createSession(providerId)
        if (!created) throw new Error('创建会话失败')
        draftSessionId = created.id
        await useStore
          .getState()
          .openProviderTab(created.providerId, created.id, created.accountId)
        await useStore.getState().sendPrompt(text, sentAttachments)
        clearAttachments(created.id)
      })
      return
    }
    if (text === '/compact') {
      try {
        const next = await api.compactSession(session.id)
        // 切回同一会话或收到新轮次时，id 不变，但已经不是发起压缩的快照。
        if (useStore.getState().activeSession === session && next.id === session.id) {
          useStore.setState({ activeSession: next })
        }
      } catch (e) {
        if (useStore.getState().activeSession === session) setInput((draft) => draft || text)
        useStore
          .getState()
          .notice(`压缩失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      }
      return
    }
    if (text === '/memory') {
      await guarded(async () => {
        await sendPrompt(
          '请用 remember 工具保存本次会话的关键结论与用户偏好（若无可保存内容请直接说明）。'
        )
        clearAttachments(session.id)
      })
      return
    }
    if (text === '/plan') {
      await guarded(async () => {
        await sendPrompt('请先用 planSubmit 工具把这个需求拆解为分步计划，等待我确认后再执行。')
        clearAttachments(session.id)
      })
      return
    }
    await guarded(async () => {
      await sendPrompt(text, sentAttachments)
      clearAttachments(session.id)
    })
  }

  const slashItems = useMemo(
    () => [
      ...SLASH_COMMANDS.map((c) => ({
        key: c.cmd,
        trigger: c.cmd,
        label: c.desc,
        template: c.cmd
      })),
      ...quickCmds
        .filter((q) => q.enabled)
        .map((q) => ({
          key: `q_${q.id}`,
          trigger: `/${q.trigger}`,
          label: q.name,
          template: q.template
        })),
      // 技能也作为斜杠命令暴露；输入后由 AI 调 readSkill 读取正文（渐进披露，不塞满上下文）
      ...skills
        .filter((s) => s.name.trim() && s.enabled !== false)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((s) => ({
          key: `skill_${s.path}`,
          trigger: `/${s.name.trim().replace(/^\/+/, '').replace(/\s+/g, '-')}`,
          label: `技能 · ${s.description || s.name}`,
          template: `请使用技能「${s.name.trim()}」完成任务：`
        }))
    ],
    [quickCmds, skills]
  )
  const slashFiltered = useMemo(() => {
    const q = input.startsWith('/') ? input.slice(1).trim().toLowerCase() : ''
    if (!q) return slashItems
    return slashItems.filter(
      (c) => c.trigger.toLowerCase().includes(q) || c.label.toLowerCase().includes(q)
    )
  }, [slashItems, input])

  useEffect(() => {
    if (slashOpen) slashSelectedRef.current?.scrollIntoView({ block: 'nearest' })
  }, [slashOpen, slashIndex, slashFiltered.length])

  // 不再按长度自动折叠历史：长回复落盘时突然收起会让用户以为刚生成的正文「折叠没了」。
  // 性能靠 TurnItem/TurnBody 的 memo 与 store 的轮次对象复用，不做 content-visibility：
  // 后者在长会话滚动时会让轮次延迟渲染，反而产生新的闪/跳。
  const empty = turns.length === 0 && !hasStreaming

  return (
    <div className="relative flex h-full flex-col" style={{ background: 'var(--bg)' }}>
      {/* 会话头 */}
      <div
        className="flex h-11 shrink-0 items-center gap-2 border-b px-4"
        style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}
      >
        <span className="truncate text-[12.5px] font-medium">
          {activeSession?.title ?? '新会话'}
        </span>
        {activeSession && <span className="badge badge-accent">{activeSession.providerId}</span>}
        <span className="flex-1" />
        {!auxPanel && <PureToolbar />}
      </div>

      {/* 跟随时由 ResizeObserver 贴底；上翻后才让浏览器锚定正在阅读的旧段落。 */}
      <div
        ref={scrollRef}
        className="stable-gutter flex-1 overflow-y-auto"
        style={{ overflowAnchor: atBottom ? 'none' : 'auto' }}
      >
        <div
          ref={contentRef}
          className="mx-auto flex min-h-full max-w-[780px] flex-col gap-5 px-6 py-7"
        >
          {empty && (
            <div className="flex flex-1 flex-col items-center justify-center gap-6 text-center">
              <div className="flex flex-col items-center gap-3">
                <span
                  className="flex h-12 w-12 items-center justify-center rounded-[14px] text-[19px] font-bold"
                  style={{
                    background:
                      'linear-gradient(135deg, var(--accent), color-mix(in srgb, var(--accent) 62%, #8b5cf6))',
                    color: 'var(--on-accent)',
                    boxShadow: '0 6px 20px color-mix(in srgb, var(--accent) 28%, transparent)'
                  }}
                >
                  L
                </span>
                {mode === 'workbench' ? (
                  <>
                    <div className="text-[15px] font-semibold">Agent 活动面板</div>
                    <div
                      className="max-w-[400px] text-[12.5px] leading-[1.75]"
                      style={{ color: 'var(--text-dim)' }}
                    >
                      这里只显示本地工具调用、文件改动与需要确认的操作。
                      <br />
                      对话内容看左侧网页，不重复显示。
                    </div>
                  </>
                ) : (
                  <>
                    <div className="text-[15px] font-semibold">
                      {activeSession ? '开始你的第一个任务' : '新建一个任务开始'}
                    </div>
                    <div
                      className="max-w-[400px] text-[12.5px] leading-[1.75]"
                      style={{ color: 'var(--text-dim)' }}
                    >
                      网页中的 AI 会调用本地工具读写文件、执行命令，
                      <br />
                      结果实时回传到这个面板。
                    </div>
                  </>
                )}
              </div>

              {mode === 'pure' && (
                <div className="flex w-full max-w-[560px] flex-col gap-3">
                  {/* 初始化项目：新任务空态的主入口，点击弹出目录确认弹窗 */}
                  <button
                    className="group flex w-full items-center gap-3 rounded-[var(--r-xl)] border p-4 text-left transition-colors duration-[130ms]"
                    style={{
                      borderColor: 'color-mix(in srgb, var(--accent) 38%, var(--border))',
                      background: 'var(--accent-soft)'
                    }}
                    onClick={() => {
                      setInitName(
                        activeSession?.title && activeSession.title !== '新会话'
                          ? activeSession.title
                          : ''
                      )
                      setInitOpen(true)
                    }}
                  >
                    <span
                      className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[11px]"
                      style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
                    >
                      <IconFolder size={17} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-semibold">初始化项目</span>
                      <span
                        className="mt-0.5 block truncate text-[11.5px]"
                        style={{ color: 'var(--text-dim)' }}
                      >
                        {project?.root ?? '选择一个工作目录，AI 才能读写本地文件'}
                      </span>
                    </span>
                    <span
                      className="flex shrink-0 items-center gap-0.5 text-[11.5px]"
                      style={{ color: 'var(--accent)' }}
                    >
                      {project ? '更换' : '选择目录'}
                      <IconChevronRight size={12} />
                    </span>
                  </button>

                  {/* 快捷起手式 */}
                  <div className="grid w-full grid-cols-2 gap-2">
                    {QUICK_STARTS.map((q) => (
                      <button
                        key={q.title}
                        className="card card-interactive flex flex-col items-start gap-1 p-3 text-left"
                        onClick={() => {
                          setInput(q.prompt)
                          document.querySelector<HTMLTextAreaElement>('textarea')?.focus()
                        }}
                      >
                        <span className="text-[12px] font-medium">{q.title}</span>
                        <span
                          className="line-clamp-2 text-[11px] leading-[1.55]"
                          style={{ color: 'var(--text-hint)' }}
                        >
                          {q.desc}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <TurnHistory
            turns={turns}
            showActions={mode === 'pure'}
            assistantActionIds={assistantActionIds}
            onEditUser={startEdit}
          />
          {/* 文件变更汇总：按「本轮任务」聚合所有轮次的 diff，展示在活动流末尾 */}
          {taskChangeResults.length > 0 && (
            <ChangeCard results={taskChangeResults} running={lastTurn?.status === 'streaming'} />
          )}
          {/* 只显示当前任务进行中的实时思考；任务结束后网页可能还有迟到的思考块，
              不能让它挂在最终答复下面，看起来像「还在想」 */}
          {liveThinking && mode === 'pure' && <LiveThinkingPanel streaming={!hasStreaming} />}

          {hasStreaming && mode === 'pure' && <StreamingReply />}
          <TaskStatusRow sessionId={activeSession?.id ?? ''} toolRunning={toolRunning} />
        </div>
        {/* 用户向上翻看时不强行拉回底部，只给一个回到最新的入口（对齐 cuckoo） */}
        {!atBottom && (
          <div className="sticky bottom-3 z-10 mx-auto flex w-fit justify-center" role="presentation">
            <button
              className="anim-pop flex items-center gap-1 rounded-full px-3 py-1.5 text-[11.5px]"
              style={{
                background: 'var(--surface-raised)',
                border: '1px solid var(--border)',
                boxShadow: 'var(--shadow-md)',
                color: 'var(--text-dim)'
              }}
              title="回到最新消息"
              onClick={() => scrollToBottom(true)}
            >
              <IconChevronDown size={12} className="rotate-180" />
              回到最新
            </button>
          </div>
        )}
      </div>

      {/* 计划确认 */}
      {plan && plan.status === 'draft' && (
        <div className="mx-auto mb-2 w-full max-w-[780px] px-6">
          <div className="anim-pop card p-3.5">
            <div className="mb-2.5 flex items-center gap-2">
              <span className="badge badge-accent">计划待确认</span>
              <span className="truncate text-[12.5px] font-medium">{plan.goal}</span>
            </div>
            <div className="mb-3 space-y-1.5">
              {plan.items.map((it, i) => (
                <div key={it.id} className="flex items-start gap-2.5 text-[12.5px]">
                  <span
                    className="mt-[3px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[9.5px] font-semibold tabular-nums"
                    style={{ background: 'var(--bg-hover)', color: 'var(--text-dim)' }}
                  >
                    {i + 1}
                  </span>
                  <div className="min-w-0">
                    <div>{it.title}</div>
                    {it.detail && (
                      <div className="text-[11.5px]" style={{ color: 'var(--text-hint)' }}>
                        {it.detail}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button
                className="btn btn-sm btn-outline"
                onClick={() => {
                  const sid = plan.sessionId
                  useStore.setState({ plan: null })
                  void api.confirmPlan(sid, false)
                }}
              >
                放弃
              </button>
              <button
                className="btn btn-sm btn-primary"
                onClick={() => {
                  const sid = plan.sessionId
                  useStore.setState({ plan: null })
                  void api.confirmPlan(sid, true)
                }}
              >
                <IconCheck size={12} /> 确认执行
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 危险操作确认（内联版） */}
      {confirmRequest && (
        <div className="mx-auto mb-2 w-full max-w-[780px] px-6">
          <div
            className="anim-pop rounded-[var(--r-lg)] p-3"
            style={{
              background: 'var(--danger-soft)',
              border: '1px solid color-mix(in srgb, var(--danger) 30%, transparent)'
            }}
          >
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--danger)' }}>
                危险操作确认
              </span>
              {confirmRequest.sessionId && confirmRequest.sessionId !== activeSession?.id && (
                <span className="text-[10.5px]" style={{ color: 'var(--text-hint)' }}>
                  来自「
                  {sessions.find((s) => s.id === confirmRequest.sessionId)?.title ?? '其他会话'}」
                </span>
              )}
            </div>
            <div
              className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-[var(--r-sm)] px-2 py-1.5 text-[11.5px] leading-relaxed"
              style={{ color: 'var(--text-body)', background: 'color-mix(in srgb, var(--surface) 52%, transparent)' }}
            >
              {confirmRequest.reason}
            </div>
            <div className="mt-2.5 flex justify-end gap-2">
              <button className="btn btn-sm btn-outline" onClick={() => void answerConfirm(false)}>
                拒绝
              </button>
              <button className="btn btn-sm btn-danger" onClick={() => void answerConfirm(true)}>
                允许
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 输入区 */}
      <div className="relative shrink-0 px-6 pb-4 pt-1">
        <div
          data-composer="true"
          className="relative mx-auto flex max-w-[780px] flex-col rounded-[var(--r-xl)] transition-colors duration-[160ms]"
        >
          {attachments.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 px-3 pt-3">
              {attachments.map((a) =>
                a.uploading || (a.progress !== undefined && a.progress < 100) ? (
                  <UploadTile
                    key={a.key}
                    name={a.name}
                    preview={a.preview}
                    progress={a.progress ?? 0}
                  />
                ) : a.preview ? (
                  <div key={a.key} className="group relative h-12 w-12">
                    <div
                      role="button"
                      tabIndex={0}
                      className="h-full w-full cursor-pointer overflow-hidden rounded-[10px]"
                      style={{
                        border: '1px solid var(--border-strong)',
                        background: 'var(--bg)'
                      }}
                      title={a.key || a.name}
                      onClick={() =>
                        setPreviewImage({ src: a.preview!, name: a.name, path: a.key })
                      }
                    >
                      <img src={a.preview} alt={a.name} className="h-full w-full object-cover" />
                    </div>
                    <button
                      className="absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded-full opacity-0 transition-opacity duration-[100ms] group-hover:opacity-100"
                      style={{
                        background: 'rgba(15,17,21,.72)',
                        color: '#fff',
                        border: 'none',
                        cursor: 'pointer'
                      }}
                      title="移除附件"
                      onClick={(e) => {
                        e.stopPropagation()
                        if (activeSession) removeAttachment(activeSession.id, a)
                      }}
                    >
                      <IconClose size={9} />
                    </button>
                  </div>
                ) : (
                  <div
                    key={a.key}
                    className="group relative flex h-12 max-w-[220px] items-center gap-1.5 rounded-[10px] px-2.5"
                    style={{
                      border: '1px solid var(--border)',
                      background: 'var(--surface-sunken)'
                    }}
                    title={a.key || a.name}
                  >
                    <span className="shrink-0" style={{ color: 'var(--text-hint)' }}>
                      <IconFile size={13} />
                    </span>
                    <span className="truncate text-[11px]">{a.name}</span>
                    <button
                      className="absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded-full opacity-0 transition-opacity duration-[100ms] group-hover:opacity-100"
                      style={{
                        background: 'rgba(15,17,21,.72)',
                        color: '#fff',
                        border: 'none',
                        cursor: 'pointer'
                      }}
                      title="移除附件"
                      onClick={(e) => {
                        e.stopPropagation()
                        if (activeSession) removeAttachment(activeSession.id, a)
                      }}
                    >
                      <IconClose size={9} />
                    </button>
                  </div>
                )
              )}
            </div>
          )}
          {/* 斜杠菜单锚定在输入框上；宽度与输入框一致（Qoder 同款命令面板） */}
          {slashOpen && (
            <div
              className="anim-pop absolute bottom-full left-0 z-50 mb-2 w-full max-w-[calc(100vw-32px)] overflow-hidden rounded-[var(--r-xl)]"
              style={{
                background: 'var(--surface-raised)',
                border: '1px solid var(--border)',
                boxShadow: 'var(--shadow-lg)'
              }}
            >
              <div
                className="border-b px-3 py-2 text-[11px] font-medium"
                style={{ borderColor: 'var(--border-soft)', color: 'var(--text-dim)' }}
              >
                命令
              </div>
              <div className="max-h-[300px] overflow-y-auto p-1">
                {slashFiltered.map((c, i) => (
                  <button
                    key={c.key}
                    ref={i === slashIndex ? slashSelectedRef : undefined}
                    className="flex h-[32px] w-full items-center gap-3 rounded-[var(--r-sm)] px-2.5 text-left transition-colors duration-[100ms]"
                    style={{ background: i === slashIndex ? 'var(--bg-active)' : 'transparent' }}
                    onMouseEnter={() => setSlashIndex(i)}
                    onClick={() => {
                      setInput(c.template.includes('{{input}}') ? c.template : `${c.template} `)
                      setSlashOpen(false)
                    }}
                  >
                    <span
                      className="w-[190px] shrink-0 truncate whitespace-nowrap font-mono text-[12px] font-medium"
                      style={{ color: i === slashIndex ? 'var(--accent)' : 'var(--text)' }}
                      title={c.trigger}
                    >
                      {c.trigger}
                    </span>
                    <span
                      className="min-w-0 flex-1 truncate text-[11.5px]"
                      style={{ color: 'var(--text-dim)' }}
                    >
                      {c.label}
                    </span>
                  </button>
                ))}
                {slashFiltered.length === 0 && (
                  <div className="px-2.5 py-3 text-[11.5px]" style={{ color: 'var(--text-hint)' }}>
                    没有匹配的指令或技能
                  </div>
                )}
              </div>
              <div
                className="flex items-center justify-between border-t px-3 py-2 text-[11px]"
                style={{
                  borderColor: 'var(--border-soft)',
                  background: 'var(--surface-sunken)',
                  color: 'var(--text-hint)'
                }}
              >
                <span>输入内容以搜索命令、技能或快捷指令</span>
                <IconChevronDown size={12} className="opacity-60" />
              </div>
            </div>
          )}
          <div
            className="group flex h-[10px] shrink-0 cursor-row-resize items-center justify-center"
            title="拖动调整输入框高度，双击恢复默认"
            onPointerDown={startComposerResize}
            onPointerMove={moveComposerResize}
            onPointerUp={endComposerResize}
            onPointerCancel={endComposerResize}
            onDoubleClick={() => setComposerHeight(0)}
          >
            <span
              className="h-[3px] w-8 rounded-full opacity-0 transition-opacity duration-150 group-hover:opacity-100"
              style={{ background: 'var(--border-strong)' }}
            />
          </div>
          {editingTurnId && (
            <div
              className="flex items-center gap-2 px-4 pt-3 text-[11px]"
              style={{ color: 'var(--text-hint)' }}
            >
              <IconEdit size={12} />
              <span>正在编辑消息 · 发送后将作为新消息重新提问</span>
              <button
                className="ml-auto rounded-[var(--r-sm)] px-1.5 py-0.5 transition-colors duration-[120ms] hover:bg-[var(--bg-hover)]"
                onClick={() => {
                  setEditingTurnId(null)
                  setInput('')
                }}
              >
                取消
              </button>
            </div>
          )}
          <textarea
            ref={inputRef}
            className="max-h-44 min-h-[46px] w-full resize-none bg-transparent px-4 pt-3 text-[13.5px] leading-[1.6] outline-none"
            disabled={initializing}
            style={{
              color: 'var(--text)',
              ...(composerHeight ? { height: composerHeight, maxHeight: 'none' } : {})
            }}
            placeholder={editingTurnId ? '修改后按 Enter 重新发送…' : '交给 Lidow 一个任务…'}
            value={input}
            onChange={(e) => {
              setInput(e.target.value)
              setSlashOpen(e.target.value.startsWith('/') && !e.target.value.includes(' '))
              setSlashIndex(0)
            }}
            onPaste={(e) => {
              const dt = e.clipboardData
              if (!dt) return
              const files = [...dt.items]
                .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
                .map((it) => it.getAsFile())
                .filter((f): f is File => Boolean(f))
              if (files.length === 0) return
              // 同时带文字时保留原生粘贴，避免吞掉用户复制的文本
              if (dt.getData('text/plain')) return
              e.preventDefault()
              if (!activeSession) {
                useStore.getState().notice('请先新建或选择会话，再粘贴图片', 'warn')
                return
              }
              const session = activeSession
              const pasted = files.slice(0, 4)
              const stamp = Date.now()
              const placeholderKeys = pasted.map(
                (_, i) => `paste-${stamp}-${i}-${Math.random().toString(36).slice(2, 5)}`
              )
              // 粘贴瞬间先放占位图 + 0% 进度圈；等 FileReader/注入完成才出现
              // 缩略图会让用户以为没反应（实测约 1 秒空白）。
              setPendingAttachments((prev) => ({
                ...prev,
                [session.id]: [
                  ...(prev[session.id] ?? []),
                  ...pasted.map((f, i) => ({
                    key: placeholderKeys[i]!,
                    name: f.name || `粘贴图片 ${i + 1}`,
                    uploading: true,
                    progress: 0
                  }))
                ]
              }))
              const clearPasteTimers = (): void => {
                for (const key of placeholderKeys) {
                  const t = uploadTimers.current[key]
                  if (t) {
                    window.clearInterval(t)
                    delete uploadTimers.current[key]
                  }
                }
              }
              for (const key of placeholderKeys) {
                const timer = window.setInterval(() => {
                  setPendingAttachments((prev) => {
                    const list = prev[session.id]
                    if (!list) return prev
                    return {
                      ...prev,
                      [session.id]: list.map((a) =>
                        a.key === key && a.uploading
                          ? { ...a, progress: Math.min(90, (a.progress ?? 0) + 7) }
                          : a
                      )
                    }
                  })
                }, 120)
                uploadTimers.current[key] = timer
              }
              const updatePlaceholders = (
                fn: (a: { key: string; name: string; preview?: string; progress?: number }, i: number) => {
                  key: string
                  name: string
                  preview?: string
                  progress?: number
                }
              ): void => {
                setPendingAttachments((prev) => ({
                  ...prev,
                  [session.id]: (prev[session.id] ?? []).map((a) => {
                    const i = placeholderKeys.indexOf(a.key)
                    return i >= 0 ? fn(a, i) : a
                  })
                }))
              }
              const dropPlaceholders = (): void => {
                setPendingAttachments((prev) => ({
                  ...prev,
                  [session.id]: (prev[session.id] ?? []).filter(
                    (a) => !placeholderKeys.includes(a.key)
                  )
                }))
              }
              const pastedUrls: string[] = []
              void Promise.all(
                pasted.map(
                  (f) =>
                    new Promise<string>((resolve, reject) => {
                      const reader = new FileReader()
                      reader.onload = () => resolve(String(reader.result ?? ''))
                      reader.onerror = () => reject(reader.error ?? new Error('读取剪贴板图片失败'))
                      reader.readAsDataURL(f)
                    })
                )
              )
                .then((images) => {
                  pastedUrls.push(...images)
                  // 读到本地 data URL 就立刻显示缩略图，注入网页期间只转圈不空白
                  updatePlaceholders((a, i) => ({
                    ...a,
                    preview: images[i] ?? a.preview,
                    name: pasted[i]?.name || a.name,
                    progress: Math.max(a.progress ?? 0, 50)
                  }))
                  return api.pasteWebImages(session.id, images)
                })
                .then((r) => {
                  if (r.ok) {
                    clearPasteTimers()
                    updatePlaceholders((a, i) => ({
                      ...a,
                      preview: r.files?.[i]?.preview ?? pastedUrls[i] ?? a.preview,
                      name: r.files?.[i]?.name ?? a.name,
                      progress: 100
                    }))
                    window.setTimeout(() => {
                      setPendingAttachments((prev) => {
                        const rest = (prev[session.id] ?? []).filter(
                          (a) => !placeholderKeys.includes(a.key)
                        )
                        const finals = (r.files ?? []).map((f, i) => ({
                          key: f.path,
                          name: f.name,
                          preview: f.preview ?? pastedUrls[i]
                        }))
                        return { ...prev, [session.id]: [...rest, ...finals] }
                      })
                    }, 220)
                    return
                  }
                  clearPasteTimers()
                  dropPlaceholders()
                  useStore.getState().notice(r.message ?? '图片附加失败', 'warn')
                })
                .catch((err) => {
                  clearPasteTimers()
                  dropPlaceholders()
                  useStore
                    .getState()
                    .notice(
                      `图片附加失败：${err instanceof Error ? err.message : String(err)}`,
                      'error'
                    )
                })
            }}
            onKeyDown={(e) => {
              // 候选确认键有时在 compositionend 后到达，此时仍带 IME 键码 229。
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
              if (slashOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault()
                const n = slashFiltered.length
                if (n > 0)
                  setSlashIndex((i) => (e.key === 'ArrowDown' ? (i + 1) % n : (i - 1 + n) % n))
                return
              }
              if (slashOpen && e.key === 'Enter') {
                const item = slashFiltered[slashIndex]
                if (item) {
                  e.preventDefault()
                  setInput(
                    item.template.includes('{{input}}') ? item.template : `${item.template} `
                  )
                  setSlashOpen(false)
                  return
                }
                // 没有匹配时不吞回车：先收起菜单，下一次 Enter 正常发送
                setSlashOpen(false)
                return
              }
              if (e.key === 'Escape') {
                setSlashOpen(false)
                return
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void submit()
              }
            }}
          />
          <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2.5 pt-1">
            <button
              className="btn btn-ghost btn-icon btn-sm"
              title="上传文件/图片（附加到网页输入区）"
              onClick={() => {
                if (!activeSession) {
                  useStore.getState().notice('请先新建或选择会话，再上传附件', 'warn')
                  return
                }
                if (WEB_MODE) {
                  void api
                    .overlayToggle(activeSession.id, 'upload-file')
                    .catch(() => useStore.getState().notice('网页附件入口未就绪', 'warn'))
                  return
                }
                startUpload(activeSession.id)
              }}
            >
              <IconAttach size={13} />
            </button>
            <PermissionPicker />
            {hasThinkToggle && (
              <ComposerToggle
                label={thinkLabel}
                icon={<IconBrain size={13} />}
                state={toggleReady ? toggleState.think : null}
                available={toggleReady && toggleState.thinkAvailable}
                busy={busy}
                onToggle={() => {
                  if (!activeSession) return
                  void api
                    .overlayToggle(activeSession.id, 'toggle-think')
                    .then((ok) => {
                      if (!ok) useStore.getState().notice('网页未就绪，暂时无法切换深度思考', 'warn')
                    })
                    .catch(() => useStore.getState().notice('切换深度思考失败', 'warn'))
                }}
              />
            )}
            {hasSearchToggle && (
              <ComposerToggle
                label="智能搜索"
                icon={<IconGlobe size={13} />}
                state={toggleReady ? toggleState.search : null}
                available={toggleReady && toggleState.searchAvailable}
                busy={busy}
                onToggle={() => {
                  if (!activeSession) return
                  void api
                    .overlayToggle(activeSession.id, 'toggle-search')
                    .then((ok) => {
                      if (!ok) useStore.getState().notice('网页未就绪，暂时无法切换联网搜索', 'warn')
                    })
                    .catch(() => useStore.getState().notice('切换联网搜索失败', 'warn'))
                }}
              />
            )}
            <span className="flex-1" />
            {models && models.options.length > 0 && (
              <div className="relative" ref={modelRef}>
                <button
                  className="composer-chip max-w-[190px] disabled:opacity-40"
                  title="选择模型"
                  disabled={busy}
                  onClick={openModelMenu}
                >
                  <span className="max-w-[160px] truncate">{models.current || '模型'}</span>
                  <IconChevronDown
                    size={11}
                    className={`transition-transform duration-[130ms] ${
                      modelOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {modelOpen &&
                  modelMenuPos &&
                  createPortal(
                    <div
                      ref={modelMenuRef}
                      className="fixed z-[100] w-[260px] overflow-hidden rounded-[var(--r-lg)] p-1"
                      style={{
                        right: modelMenuPos.right,
                        bottom: modelMenuPos.bottom,
                        background: 'var(--surface-raised)',
                        border: '1px solid var(--border)',
                        boxShadow: 'var(--shadow-lg)'
                      }}
                      onMouseDown={(e) => e.stopPropagation()}
                    >
                      {models.options.map((o, i) => (
                        <Fragment key={o.group ? `${o.group}-${o.label}` : o.label}>
                          {o.group && o.group !== models.options[i - 1]?.group && (
                            <div
                              className="px-2.5 pb-1 pt-2 text-[10px] font-medium tracking-wide"
                              style={{ color: 'var(--text-hint)' }}
                            >
                              {o.group}
                            </div>
                          )}
                          <button
                            className="flex w-full items-start gap-2 rounded-[var(--r-sm)] px-2.5 py-2 text-left transition-colors duration-[100ms] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                            disabled={o.disabled}
                            title={o.disabled ? '当前账号不可用' : undefined}
                            onClick={() => {
                              if (!o.disabled) void chooseModel(o.label)
                            }}
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[12px] font-medium">
                                {o.label}
                              </span>
                              {o.desc && (
                                <span
                                  className="block text-[10.5px]"
                                  style={{ color: 'var(--text-hint)' }}
                                >
                                  {o.desc}
                                </span>
                              )}
                            </span>
                            {o.disabled ? (
                              <span
                                className="mt-0.5 shrink-0 text-[10px]"
                                style={{ color: 'var(--text-hint)' }}
                              >
                                不可用
                              </span>
                            ) : (
                              o.selected && (
                                <span
                                  className="mt-0.5 shrink-0"
                                  style={{ color: 'var(--accent)' }}
                                >
                                  <IconCheck size={12} />
                                </span>
                              )
                            )}
                          </button>
                        </Fragment>
                      ))}
                    </div>,
                    document.body
                  )}
              </div>
            )}
            {busy ? (
              <button
                className="btn btn-sm btn-danger"
                onClick={() => void stop(toolRunning ? 'tool' : 'generate')}
              >
                <IconStop size={11} /> {toolRunning ? '停止工具' : '停止生成'}
              </button>
            ) : (
              <button
                title="发送 (Enter)"
                className="flex h-7 w-7 items-center justify-center rounded-full transition-all duration-[130ms] disabled:opacity-30"
                style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
                disabled={!canSubmitPrompt(input, attachments, busy, initializing)}
                onClick={() => void submit()}
              >
                <IconArrowUp size={15} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 图片预览：点击纯模式里的附件缩略图打开 */}
      {previewImage &&
        createPortal(
          <div
            className="fixed inset-0 z-[130] flex items-center justify-center p-8"
            style={{ background: 'rgba(9,12,18,.78)', backdropFilter: 'blur(4px)' }}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setPreviewImage(null)
            }}
          >
            <div
              className="relative flex max-h-[90vh] max-w-[92vw] flex-col items-center"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <img
                src={previewImage.src}
                alt={previewImage.name}
                className="max-h-[82vh] max-w-[88vw] rounded-[12px] object-contain"
                style={{ boxShadow: '0 24px 64px rgba(0,0,0,.5)' }}
              />
              <div
                className="mt-3 flex max-w-[80vw] items-center gap-3 text-[11.5px]"
                style={{ color: 'rgba(255,255,255,.82)' }}
              >
                <span className="truncate">{previewImage.name}</span>
                {previewImage.path && (
                  <span className="truncate" style={{ color: 'rgba(255,255,255,.45)' }}>
                    {previewImage.path}
                  </span>
                )}
              </div>
              <button
                className="absolute -right-2 -top-2 flex h-7 w-7 items-center justify-center rounded-full"
                style={{
                  background: 'rgba(15,17,21,.85)',
                  color: '#fff',
                  border: '1px solid rgba(255,255,255,.18)',
                  cursor: 'pointer'
                }}
                title="关闭"
                onClick={() => setPreviewImage(null)}
              >
                <IconClose size={12} />
              </button>
            </div>
          </div>,
          document.body
        )}

      {/* 初始化项目弹窗：选择/更换工作目录，确认后回到对话输入 */}
      {initOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[76] flex items-center justify-center px-6"
            style={{ background: 'rgba(9,12,18,.42)', backdropFilter: 'blur(3px)' }}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !initPicking) setInitOpen(false)
            }}
          >
            <div
              className="anim-pop w-full max-w-[460px] overflow-hidden rounded-[18px]"
              style={{
                background: 'var(--surface-raised)',
                border: '1px solid var(--border-strong)',
                boxShadow: '0 24px 64px rgba(0,0,0,.28)'
              }}
            >
              <div
                className="flex items-center gap-2.5 border-b px-5 py-4"
                style={{ borderColor: 'var(--border-soft)' }}
              >
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
                  style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                >
                  <IconFolder size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[14px] font-semibold">第一步：初始化项目</div>
                  <div className="mt-0.5 text-[11px]" style={{ color: 'var(--text-hint)' }}>
                    AI 需要一个工作目录才能读写你的文件
                  </div>
                </div>
                <button
                  className="btn btn-sm btn-ghost btn-icon"
                  title="关闭"
                  disabled={initPicking}
                  onClick={() => setInitOpen(false)}
                >
                  <IconClose size={12} />
                </button>
              </div>
              <div className="space-y-3 px-5 py-4">
                <div className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-dim)' }}>
                  选定目录后再开始对话；之后也可以在左侧项目菜单中切换。
                </div>
                <div
                  className="rounded-[var(--r-md)] border px-3 py-2.5 font-mono text-[11.5px] break-all"
                  style={{
                    borderColor: 'var(--border-soft)',
                    background: 'var(--surface-sunken)',
                    color: project ? 'var(--text)' : 'var(--warning)'
                  }}
                >
                  {project?.root ?? '尚未选择目录'}
                </div>
                <label className="block">
                  <span className="mb-1 block text-[11.5px]" style={{ color: 'var(--text-dim)' }}>
                    会话名称（可选）
                  </span>
                  <input
                    className="field h-9"
                    maxLength={40}
                    placeholder="例如：修复登录问题；留空则自动命名"
                    value={initName}
                    onChange={(e) => setInitName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void finishInit()
                      }
                    }}
                  />
                </label>
              </div>
              <div
                className="flex items-center justify-end gap-2 border-t px-5 py-3"
                style={{ borderColor: 'var(--border-soft)', background: 'var(--surface-sunken)' }}
              >
                <button
                  className="btn btn-sm btn-ghost"
                  disabled={initPicking}
                  onClick={() => setInitOpen(false)}
                >
                  取消
                </button>
                <button
                  className="btn btn-sm btn-outline"
                  disabled={initPicking}
                  onClick={() => void pickProjectDir()}
                >
                  {initPicking ? '选择中…' : project ? '更换目录' : '选择目录'}
                </button>
                <button
                  className="btn btn-sm btn-primary"
                  disabled={!project || initPicking || initStarting}
                  onClick={() => void finishInit()}
                >
                  {initStarting ? '初始化中…' : '开始对话'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* 初始化锁：系统提示词发出到 AI 首次回复之间禁止输入 */}
      {initializing && (
        <div
          className="absolute inset-0 z-[60] flex items-center justify-center p-6"
          style={{
            background: 'color-mix(in srgb, var(--bg) 78%, transparent)',
            backdropFilter: 'blur(3px)'
          }}
        >
          <div
            className="anim-pop card flex max-w-[430px] items-center gap-3 px-5 py-4"
            style={{ background: 'var(--surface-raised)', borderColor: 'var(--border)' }}
          >
            <span
              className="anim-breathe flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px]"
              style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <IconWhale size={20} />
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold">正在初始化，请稍等</div>
              <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--text-hint)' }}>
                正在发送系统提示词并建立工具连接，完成后即可开始对话
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

import { nanoid } from 'nanoid'
import type { ToolCall } from '@shared/types'

export interface ParsedReply {
  /** 去除工具调用块后的纯回复文本（展示用） */
  cleanText: string
  calls: ToolCall[]
  /** 解析失败但存在块时的原始内容，用于提示用户手动解析 */
  malformed: string[]
  /** 本次是否消费了平台原生方言（DSML / XML invoke） */
  native?: boolean
}

type ProtocolFence = { kind: 'declared' | 'json'; text: string; body: string }
type ReplyPart = { kind: 'prose' | 'code'; text: string } | ProtocolFence

/** 只在原文上划分围栏；即使随后移除了坏块，前后两段也不能拼成新的标签。 */
function replyParts(text: string): ReplyPart[] {
  const parts: ReplyPart[] = []
  let from = 0
  let open: { marker: string; info: string; body: number; quoted: boolean; limit: number } | undefined
  // 与渲染端一样，长围栏中的短围栏不会闭合外层；兼容旧的行内 ```lidow。
  const lines = /^((?: {0,3}>)*)( {0,3})(`{3,}|~{3,})([^\r\n]*)|(?<!`)(```)([ \t]*(?:lidow|tool)(?=\s|复制下载|\{|$)[^\r\n]*)/gim
  for (const m of text.matchAll(lines)) {
    const quoted = !!m[1]
    const marker = (m[3] ?? m[5])!
    const info = (m[4] ?? m[6] ?? '').trim()
    const end = m.index + m[0].length
    if (open && m.index >= open.limit) {
      parts.push({ kind: 'code', text: text.slice(from, open.limit) })
      from = open.limit
      open = undefined
    }
    if (!open) {
      if (marker[0] === '`' && info.includes('`')) continue
      if (from < m.index) parts.push({ kind: 'prose', text: text.slice(from, m.index) })
      from = m.index
      let body = end + (text[end] === '\r' ? 1 : 0)
      if (text[body] === '\n') body++
      const outside = /^(?! {0,3}>|\r?$)/gm
      outside.lastIndex = body
      const limit = quoted ? outside.exec(text)?.index ?? text.length : text.length
      open = { marker, info, body, quoted, limit }
      continue
    }
    if (info || !marker.startsWith(open.marker) || quoted !== open.quoted) continue
    const block = text.slice(from, end)
    const body = text.slice(open.body, m.index)
    // 只有原本支持的三反引号协议可产生调用；引用、长围栏、波浪线都仅用于保护示例。
    const eligible = !quoted && open.marker === '```' && !body.includes('```')
    if (eligible && /^(?:lidow|tool)(?:\s|复制下载|\{|$)/i.test(open.info)) {
      parts.push({ kind: 'declared', text: block, body })
    } else if (eligible && /^(?:json)?(?:复制下载)?$/i.test(open.info) && /"tool"\s*:/.test(body)) {
      // 只剥离已知的 DOM 前缀，不能从任意示例中截取一段 JSON。
      const raw = body.replace(/^\s*(?:\w*复制下载)\s*/, '')
      parts.push({ kind: 'json', text: block, body: raw })
    } else {
      parts.push({ kind: 'code', text: block })
    }
    from = end
    open = undefined
  }
  if (open) {
    parts.push({ kind: 'code', text: text.slice(from, open.limit) })
    from = open.limit
  }
  if (from < text.length) parts.push({ kind: 'prose', text: text.slice(from) })
  return parts
}

/**
 * 平台原生工具调用方言的标记：DeepSeek 的 `<｜｜DSML｜｜calls>` 用全角竖线，
 * 也有模型退回通用 `<invoke name="…">`。标记可能带空白（`< ｜ ｜ DSML ｜ ｜ calls>`），
 * 且闭合标签经常缺斜杠（实测 `<｜｜DSML｜｜parameter>` 既是开也是闭），
 * 所以不能按标准 XML 解析，只能按标签顺序扫描。
 */
const DSML_MARK_RE = /\s*[｜|]{1,2}\s*DSML\s*[｜|]{1,2}\s*/gi

/** 去掉标记后的单个标签：<(/)invoke|parameter|calls 属性> */
const NATIVE_TAG_RE = /<(\/?)(invoke|parameter|calls)\b([^>]*)>/gi

function attrValue(attrs: string, key: string): string | null {
  const m = new RegExp(`${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs)
  if (!m) return null
  return (m[1] ?? m[2] ?? m[3] ?? '').trim()
}

/**
 * 解析平台原生工具调用方言。
 *
 * 为什么必须自己做：网页版 AI 一旦没按 lidow 协议输出，就会退回它自己的
 * 服务端方言（DeepSeek 的 DSML）。这段文本会被网页渲染成一堆标签"乱码"，
 * 而工具一个都不会执行 —— 用户看到的就是「AI 吐了一屏乱码，然后什么都没发生」。
 *
 * @returns 命中的调用、剔除方言后的干净文本、是否检测到方言
 */
export function parseNativeCalls(reply: string): { calls: ToolCall[]; cleanText: string; hit: boolean } {
  return parseNativeParts(replyParts(reply))
}

function parseNativeParts(parts: ReplyPart[], onProtocol?: (part: ProtocolFence) => string) {
  const mark = new RegExp(DSML_MARK_RE.source, 'i')
  const hit = parts.some((p) => p.kind === 'prose' && (mark.test(p.text) || /<invoke\s+name\s*=/i.test(p.text)))
  const calls: ToolCall[] = []
  let cur: { name: string; input: Record<string, unknown> } | null = null
  let param: { key: string; asJson: boolean; value: string } | null = null
  let callsDepth = 0
  let showText = true
  let rest = ''

  const flushParam = (): void => {
    if (!cur || !param) return
    const target = cur
    const p = param
    param = null
    const raw = p.value.replace(/^\r?\n/, '').replace(/\r?\n$/, '')
    if (p.asJson) {
      try {
        target.input[p.key] = JSON.parse(raw)
        return
      } catch {
        /* 声明是 JSON 但解析失败：按原文保留，别丢内容 */
      }
    }
    target.input[p.key] = raw
  }
  const flushCall = (): void => {
    flushParam()
    if (cur && cur.name) calls.push({ id: `call_${nanoid(8)}`, name: cur.name, input: cur.input })
    cur = null
  }

  // 只在下一枚完整标签到达时结算参数；跨过的围栏属于参数原文，不参与识别。
  let pending = ''
  for (const part of parts) {
    if (part.kind !== 'prose') {
      if (showText) {
        if (onProtocol && 'body' in part) part.text = onProtocol(part)
        rest += part.text
      } else if (param) pending += part.text
      continue
    }
    if (!hit) {
      rest += part.text
      continue
    }
    // DSML 归一化和多余空行清理都只作用于正文段，不改变示例。
    const s = part.text.replace(DSML_MARK_RE, '')
    let visible = ''
    let lastEnd = 0
    for (const m of s.matchAll(NATIVE_TAG_RE)) {
      const between = s.slice(lastEnd, m.index)
      if (showText) visible += between
      if (param) param.value += pending + between
      pending = ''
      lastEnd = m.index + m[0].length

      const closing = m[1] === '/'
      const tag = (m[2] ?? '').toLowerCase()
      const attrs = m[3] ?? ''
      // 只在最外层 calls 或独立 invoke 闭合后恢复正文。
      if (tag === 'calls') callsDepth = Math.max(0, callsDepth + (closing ? -1 : 1))
      showText = callsDepth === 0 && closing && (tag === 'calls' || tag === 'invoke')

      if (tag === 'calls') {
        flushCall()
        continue
      }
      if (tag === 'invoke') {
        flushCall()
        if (closing) continue
        const name = attrValue(attrs, 'name')
        if (name) cur = { name, input: {} }
        continue
      }
      // parameter：无论是开还是闭（方言里闭合常缺斜杠），都先结算上一个参数
      flushParam()
      if (closing) continue
      const key = attrValue(attrs, 'name')
      if (!key) continue
      param = { key, asJson: /string\s*=\s*["']?false/i.test(attrs), value: '' }
    }
    if (showText) visible += s.slice(lastEnd)
    else if (param) pending += s.slice(lastEnd)
    rest += visible.replace(/\n{3,}/g, '\n\n')
  }
  flushCall()
  return { calls, cleanText: hit ? rest.trim() : rest, hit }
}

/**
 * 解析 AI 回复中的工具调用。
 *
 * 两条通路：
 *  1. lidow 协议 —— ```lidow 代码块内是 JSON（首选，协议文档要求的形式）
 *  2. 平台原生方言 —— DSML / 通用 XML invoke（模型跑偏时的兜底，见 parseNativeCalls）
 *
 * 能在本地还原的方言直接执行，比"让 AI 重写一遍"省一轮往返；
 * 完全无法识别时才交给调用方发格式纠偏提示。
 */
export function parseToolCalls(reply: string): ParsedReply {
  const calls: ToolCall[] = []
  const malformed: string[] = []
  const parts = replyParts(reply)
  const native = parseNativeParts(parts, ({ kind, text: block, body: raw }) => {
    const declared = kind === 'declared'
    const rejectBlock = (): string => {
      if (!declared) return block
      malformed.push(raw.slice(0, 500))
      return ''
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      try {
        // 容忍尾逗号
        parsed = JSON.parse(raw.replace(/,\s*([}\]])/g, '$1'))
      } catch {
        return rejectBlock()
      }
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return rejectBlock()
    const obj = parsed as Record<string, unknown>
    const name = typeof obj.tool === 'string' ? obj.tool : declared && typeof obj.name === 'string' ? obj.name : null
    if (!name) return rejectBlock()
    // 参数来源（按优先级）：
    //  1) input / args 字段（协议规定的写法）
    //  2) 顶层剩余字段 —— 模型经常偷懒写成 {"tool":"bash","command":"ls -la"}，
    //     只认 input 会解析出空参数：确认框里命令是空的、工具执行无输入
    let input = (obj.input ?? obj.args ?? null) as Record<string, unknown> | null
    if (!input || typeof input !== 'object' || Object.keys(input).length === 0) {
      const extra: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(obj)) {
        if (k === 'tool' || k === 'name' || k === 'input' || k === 'args' || k === 'id') continue
        extra[k] = v
      }
      input = Object.keys(extra).length > 0 ? extra : {}
    }
    calls.push({ id: `call_${nanoid(8)}`, name, input })
    return ''
  })

  // 保留原有协议优先级；展示用的拼接文本绝不再次参与识别。
  if (calls.length > 0) return { cleanText: parts.map((part) => part.text).join('').trim(), calls, malformed }
  if (native.hit) return { cleanText: native.cleanText, calls: native.calls, malformed, native: true }
  return { cleanText: native.cleanText.trim(), calls, malformed }
}

/**
 * 识别「AI 有工具意图但格式不对」的回复。
 * 网页版 AI 不知道 lidow 协议时常见的野生格式：
 *   <write><path>a.txt</path><content>x</content></write>
 *   <｜tool▁calls｜> / <invoke name="write">…（DeepSeek 原生 DSML）
 *   纯 JSON 代码块 {"tool":"write","input":{…}}
 * 命中说明它想调工具、只是格式被拒 —— 值得用系统提示词纠一轮，
 * 而不是当普通闲聊忽略（用户会以为「AI 根本没动手」）。
 */
const WILD_TOOL_RE =
  /<\s*(?:[\w-]+:)?(?:invoke|parameter)\s+name=|<[ \t]*｜｜DSML｜｜|<\s*(write|read|edit|glob|grep|bash|pwsh|delete|webFetch|todoWrite)\b[^>]*>|["'](?:tool|name)["']\s*:\s*["'](?:write|read|edit|glob|grep|bash|pwsh|delete|webFetch|todoWrite)["']/i

export function looksLikeWildToolIntent(reply: string): boolean {
  return replyParts(reply).some((part) => {
    if (part.kind === 'code') return false
    if (part.kind === 'json' && !/^\s*\{\s*"tool"\s*:/.test(part.body)) return false
    return WILD_TOOL_RE.test(part.text)
  })
}

const PLAN_ONLY_RE =
  /(^|[。！？\n])\s*(我先|先让我|我先来|先看看|先检查|先读取|先确认|先打开|先下载|先安装|接下来我|然后我|随后我|我将|我会|我准备|我打算|我需要(先|继续|再|进一步)|我还需要|还需要|下一步|首先|I'll|I will|Let me|First,?\s+I|I need to|Next,?\s+I)/i
const ACTION_REQUEST_RE =
  /(安装|创建|新增|修改|编辑|删除|修复|运行|执行|检查|读取|写入|下载|克隆|搜索|添加|更新|实现|重构|生成|打开|install|create|edit|delete|fix|run|check|read|write|download|clone|search|add|update|implement|build)/i
/** 模型声称自己没有工具、只能给指导：这是能力误判，必须纠偏 */
const TOOL_DENIAL_RE =
  /(没有|不具备|缺少|无|无法使用|不能使用|工具集受限|工具受限).{0,20}(bash|write|edit|read|工具|tool|终端|命令)|只能.{0,12}(指导|说明|建议|告诉)|cannot.{0,20}(use|access).{0,12}tool|no.{0,8}tools?/i

/**
 * 只说明了「我接下来要做什么」、但没有下发工具调用的短回复。
 * 它不能当成任务完成：用户看到的就是 AI 说完计划就停住。
 */
export function looksLikePlanOnlyReply(reply: string): boolean {
  const text = (reply ?? '').replace(/\s+/g, ' ').trim()
  if (!text || text.length > 800) return false
  if (/[?？]\s*$/.test(text)) return false
  // 已经汇报完成/修改结果的不再催促
  if (/(已完成|完成了|已修改|已写入|已创建|已删除|成功|all done|completed|done)/i.test(text)) return false
  return PLAN_ONLY_RE.test(text)
}

/** 用户这条任务看起来是执行型请求（而不是闲聊/提问） */
export function looksLikeActionRequest(text: string): boolean {
  return ACTION_REQUEST_RE.test(text ?? '')
}

/** 回复在否认本地工具能力（“我没有 bash”“只能给安装指导”） */
export function looksLikeToolCapabilityDenial(reply: string): boolean {
  return TOOL_DENIAL_RE.test(reply ?? '')
}

/** 构造给 AI 的观察结果消息 */
export function formatObservations(results: { name: string; ok: boolean; output: string; error?: string }[]): string {
  const body = results
    .map((r) => `【工具 ${r.name} → ${r.ok ? '成功' : '失败'}】\n${r.error ? `错误: ${r.error}\n` : ''}${r.output}`)
    .join('\n\n')
  return `${body}\n\n（以上是真实的工具执行结果，请基于它继续工作；任务未完成则继续调用工具，已全部完成则给出最终答复。）`
}

/** 系统提示词核心：工具协议说明（实现在 prompt/protocol.ts，此处保留兼容导出） */
export { protocolPrompt as toolProtocolPrompt } from '@main/prompt/protocol'


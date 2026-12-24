/** 各平台的补全请求匹配规则与 SSE 帧解析函数，供原生采集器按请求独立使用。 */
export interface ProviderHookSpec {
  /** 平台 id（日志用） */
  id: string
  /** 仅观察平台自身页面发往指定来源的请求；匹配函数只接收 pathname。 */
  origins: readonly string[]
  /** 判定是否为对话补全请求 */
  isCompletion: (url: string, method: string) => boolean
  /** 判定是否为「用户主动停止」请求 */
  isStopStream?: (url: string, method: string) => boolean
  /** 从 SSE 帧对象中提取回复文本（返回增量） */
  extract: (
    frame: unknown,
    ctx?: ExtractCtx
  ) => {
    text?: string
    /** true 时 text 是本轮完整文本，直接替换累计值（新协议整段快照） */
    replace?: boolean
    think?: string
    finished?: boolean
    incomplete?: boolean
    exhausted?: boolean
  } | null
  /** 从帧对象捕获 token/消息 id（可选） */
  captureMeta?: (frame: unknown) => { accumulatedTokens?: number; msgIds?: unknown } | null
}

/** DeepSeek 补齐帧：p/v 增量补丁 + response/fragments 结构 */
interface ExtractResult {
  text?: string
  /** true 时 text 是本轮完整文本，直接替换累计值 */
  replace?: boolean
  think?: string
  finished?: boolean
  incomplete?: boolean
  /** 上下文耗尽（平台侧明确提示开新会话），触发自动续接而非普通重试 */
  exhausted?: boolean
}

/**
 * 片段类型表容器：DeepSeek 先下发 fragments 数组（含 type），之后的增量补丁
 * 只给 `response/fragments/-1/content` 这样的路径 —— 不带类型。必须记住每个
 * 下标的类型，否则思考内容会被当成正文流进对话（实测：思考过程整段显示）。
 *
 * 必须是「每条流独立」的状态：做成模块级数组时，多次会话会串数据
 * （测试里连续调用即失败）。所以由调用方传进来。
 */
interface ExtractCtx {
  fragmentTypes: string[]
  /** 当前正在追加的片段下标（-1 = 未知）：顶层 {v:"..."} 帧靠它区分 THINK / 正文 */
  currentIndex: number
  /** 是否已经处理过首个快照（后续快照只同步类型，不重复追加内容） */
  observed: boolean
  /** ChatGPT 新版 Workspace 的增量/patch 流状态 */
  chatgpt?: { id: string; text: string }
  /** Claude 旧协议 completion 字段可能是累计快照，用来算增量 */
  claudeText?: string
}

/** DeepSeek 补齐帧提取：p/v 增量补丁 + fragments APPEND + BATCH 展开（cuckoo 同款逻辑） */
function deepseekExtract(
  frame: unknown,
  ctx: ExtractCtx = { fragmentTypes: [], currentIndex: -1, observed: false }
): ExtractResult | null {
  const f = frame as Record<string, unknown>
  if (!f || typeof f !== 'object') return null
  const p = typeof f.p === 'string' ? f.p : undefined
  const v = f.v

  // BATCH 批量帧：{ o: 'BATCH', v: [子帧...] } → 逐个提取后合并
  if (f.o === 'BATCH' && Array.isArray(v)) {
    const merged: ExtractResult = {}
    for (const sub of v) {
      const r = deepseekExtract(sub, ctx)
      if (!r) continue
      if (r.text) merged.text = (merged.text ?? '') + r.text
      if (r.think) merged.think = (merged.think ?? '') + r.think
      if (r.finished) merged.finished = true
      if (r.incomplete) merged.incomplete = true
      if (r.exhausted) merged.exhausted = true
    }
    return Object.keys(merged).length > 0 ? merged : null
  }

  if (p === 'response/status' || p === 'quasi_status') {
    if (v === 'FINISHED') return { finished: true }
    if (v === 'INCOMPLETE') return { incomplete: true }
    return null
  }

  // 快照帧：{v:{response:{fragments:[{type,content}...]}}} —— 回复首段内容在这里。
  // 类型表整体替换；只有首个快照消费内容（后续快照可能是重复/更新，避免重复追加）。
  if (p === undefined && v && typeof v === 'object') {
    const resp = (v as Record<string, unknown>).response as Record<string, unknown> | undefined
    if (resp && typeof resp === 'object') {
      const frags = resp.fragments
      if (Array.isArray(frags) && frags.length > 0) {
        const types = frags.map((fr) =>
          String((fr as { type?: string })?.type ?? 'RESPONSE').toUpperCase()
        )
        ctx.fragmentTypes = types
        ctx.currentIndex = types.length - 1
        const first = !ctx.observed
        ctx.observed = true
        if (!first) return null
        const merged: ExtractResult = {}
        for (let i = 0; i < frags.length; i++) {
          const fr = frags[i] as { content?: string; text?: string }
          const content =
            typeof fr?.content === 'string'
              ? fr.content
              : typeof fr?.text === 'string'
                ? fr.text
                : ''
          if (!content) continue
          if (types[i] === 'THINK') merged.think = (merged.think ?? '') + content
          else merged.text = (merged.text ?? '') + content
        }
        return Object.keys(merged).length > 0 ? merged : null
      }
    }
  }

  // fragments APPEND：{ p: '<path>/fragments', o: 'APPEND', v: [{type, content}...] }
  if (p && p.endsWith('/fragments') && f.o === 'APPEND' && Array.isArray(v)) {
    const merged: ExtractResult = {}
    for (const frag of v) {
      const fr = frag as { type?: string; content?: string; text?: string }
      const type = String(fr?.type ?? 'RESPONSE').toUpperCase()
      ctx.fragmentTypes.push(type)
      const content =
        typeof fr?.content === 'string' ? fr.content : typeof fr?.text === 'string' ? fr.text : ''
      if (!content) continue
      if (type === 'THINK') merged.think = (merged.think ?? '') + content
      else merged.text = (merged.text ?? '') + content
    }
    ctx.currentIndex = ctx.fragmentTypes.length - 1
    return Object.keys(merged).length > 0 ? merged : null
  }

  // 文本增量补丁：p 形如 response/fragments/-1/content
  if (p && typeof v === 'string') {
    // reasoning_content / thinking_content 独立帧：内容已包含在 THINK 片段里，
    // 再追加会重复（对齐 cuckoo：这类帧直接忽略）
    if (/reasoning_content|thinking_content$/.test(p)) return null
    if (/(content|text|markdown|delta)$/.test(p)) {
      // 按片段下标判断它到底是 THINK 还是正文：
      // -1 表示当前片段。不查类型表的话，思考内容会被当正文显示（实测踩中）
      const m = /\/fragments\/(-?\d+)\//.exec(p)
      const raw = m ? Number(m[1]) : -1
      const idx = raw === -1 ? ctx.currentIndex : raw
      const type = idx >= 0 ? (ctx.fragmentTypes[idx] ?? '') : ''
      if (type === 'THINK') return { think: v }
      return { text: v }
    }
  }
  // 顶层 {v: string} 帧：DeepSeek 思考/正文的绝大多数增量都是这种形式，
  // 必须按当前片段类型归类 —— 此前一律当正文，导致思考整段漏进气泡。
  if (p === undefined && typeof v === 'string') {
    const type = ctx.fragmentTypes[ctx.currentIndex] ?? ''
    return type === 'THINK' ? { think: v } : { text: v }
  }
  return null
}

/** DeepSeek：POST /api/v0/chat/completion，SSE 帧 p/v 补丁结构 */
export const DEEPSEEK_HOOK: ProviderHookSpec = {
  id: 'deepseek',
  origins: ['https://chat.deepseek.com'],
  isCompletion: (path, method) =>
    method.toUpperCase() === 'POST' && /^\/api\/v0\/chat\/completion\/?$/.test(path),
  isStopStream: (path, method) =>
    method.toUpperCase() === 'POST' && /^\/api\/v0\/chat\/stop_stream\/?$/.test(path),
  extract: deepseekExtract,
  captureMeta: () => null
}

/**
 * ChatGPT：兼容两套 SSE 协议。
 * - 旧版 `POST /backend-api/conversation`：每帧是完整消息快照 `{message:{...}}`
 * - 新版 Workspace `POST /backend-api/f/conversation`：`event: delta` 帧，
 *   首个消息在 `{v:{message}}`，之后是 JSON-Patch：`/message/content/parts/0` append。
 *   只认 `frame.message` 会把新协议全部漏掉 → 流结束 text 为空 → 误判 empty 并重试。
 */
export const CHATGPT_HOOK: ProviderHookSpec = {
  id: 'chatgpt',
  origins: ['https://chatgpt.com', 'https://chat.openai.com'],
  isCompletion: (path, method) =>
    method.toUpperCase() === 'POST' && /^\/backend-api\/(?:f\/)?conversation\/?$/.test(path),
  extract: (frame, ctx) => {
    type Msg = {
      id?: string
      author?: { role?: string }
      content?: { parts?: unknown[] }
      status?: string
    }
    const f = frame as {
      message?: Msg
      v?: unknown
      p?: string
      o?: string
      error?: unknown
      // cuckoo 同款：上下文耗尽横幅在 conversation_detail_metadata 节点里
      type?: string
      banner_info?: { name?: string; call_to_action?: unknown }
    }
    if (!f || typeof f !== 'object') return null
    if (f.error) return null
    // 上下文耗尽：call_to_action 含 continue_in_new_chat → 触发自动续接（而非普通重试）
    if (f.type === 'conversation_detail_metadata' && f.banner_info) {
      const ctas = Array.isArray(f.banner_info.call_to_action) ? f.banner_info.call_to_action : []
      if (ctas.includes('continue_in_new_chat')) return { exhausted: true }
    }
    if (f.type === 'message_stream_complete') return { finished: true }

    const state = (ctx ?? {}) as ExtractCtx
    const cg = (state.chatgpt ??= { id: '', text: '' })

    /** 消息快照：同一 id 的后续快照只回传增量，避免把整段回答重复追加 */
    const applyMessage = (msg: Msg): ExtractResult | null => {
      if (msg.author?.role !== 'assistant') return null
      const parts = Array.isArray(msg.content?.parts)
        ? (msg.content.parts.filter((x) => typeof x === 'string') as string[])
        : null
      if (!parts) return null
      const full = parts.join('')
      if (cg.id !== (msg.id ?? '')) {
        cg.id = msg.id ?? ''
        cg.text = full
        return full ? { text: full, replace: true } : null
      }
      if (full === cg.text) return null
      if (full.indexOf(cg.text) === 0) {
        const delta = full.slice(cg.text.length)
        cg.text = full
        return delta ? { text: delta } : null
      }
      cg.text = full
      return { text: full, replace: true }
    }

    // 旧协议：顶层完整消息快照
    if (f.message && typeof f.message === 'object') {
      const r = applyMessage(f.message)
      if (r) return r
      // 用户消息也会带 finished_successfully：不能拿它当本轮回复结束
      if (f.message.author?.role === 'assistant' && f.message.status === 'finished_successfully') {
        return { finished: true }
      }
      return null
    }

    // 新协议：{v:{message}} 消息快照
    if (f.v && typeof f.v === 'object' && !Array.isArray(f.v)) {
      const msg = (f.v as { message?: Msg }).message
      if (msg) {
        const r = applyMessage(msg)
        if (r) return r
        if (msg.author?.role === 'assistant' && msg.status === 'finished_successfully') {
          return { finished: true }
        }
        return null
      }
    }

    // 新协议：JSON-Patch（{o:'patch',v:[...]} 或 {p,o,v}）
    const patches: { p?: string; o?: string; v?: unknown }[] = Array.isArray(f.v)
      ? (f.v as { p?: string; o?: string; v?: unknown }[])
      : typeof f.p === 'string'
        ? [{ p: f.p, o: f.o, v: f.v }]
        : []
    let deltaText = ''
    let replacedText = ''
    let finished = false
    for (const patch of patches) {
      if (!patch || typeof patch !== 'object') continue
      if (patch.p === '/message/content/parts/0' && typeof patch.v === 'string') {
        if (patch.o === 'append') {
          deltaText += patch.v
          cg.text += patch.v
        } else if (patch.o === 'replace') {
          replacedText = patch.v
          cg.text = patch.v
        }
      } else if (patch.p === '/message/status' && patch.v === 'finished_successfully') {
        finished = true
      }
    }
    if (replacedText) return { text: replacedText, replace: true, ...(finished ? { finished } : {}) }
    if (deltaText || finished) {
      return {
        ...(deltaText ? { text: deltaText } : {}),
        ...(finished ? { finished } : {})
      }
    }
    return null
  }
}

/** Claude：POST /api/.../completion，SSE 事件含 completion 字段增量 */
export const CLAUDE_HOOK: ProviderHookSpec = {
  id: 'claude',
  origins: ['https://claude.ai'],
  isCompletion: (path, method) =>
    method.toUpperCase() === 'POST' &&
    /^\/api\/organizations\/[^/]+\/chat_conversations\/[^/]+\/completion\/?$/.test(path),
  isStopStream: (path, method) =>
    method.toUpperCase() === 'POST' &&
    /^\/api\/organizations\/[^/]+\/chat_conversations\/[^/]+\/completion\/stop\/?$/.test(path),
  extract: (frame, ctx) => {
    const f = frame as {
      type?: string
      completion?: string
      stop_reason?: string
      delta?: { text?: string }
    }
    if (!f || typeof f !== 'object') return null
    const state = (ctx ?? {}) as ExtractCtx
    if (f.type === 'completion' && typeof f.completion === 'string') {
      // 旧版 claude.ai 的 completion 是「到目前为止全文」：直接追加会整段重复
      const prev = state.claudeText ?? ''
      state.claudeText = f.completion
      if (f.completion.startsWith(prev)) return { text: f.completion.slice(prev.length) }
      return { text: f.completion, replace: true }
    }
    if (f.type === 'content_block_delta' && typeof f.delta?.text === 'string') {
      state.claudeText = (state.claudeText ?? '') + f.delta.text
      return { text: f.delta.text }
    }
    if (f.stop_reason) return { finished: true }
    return null
  }
}

export const HOOKS: Record<string, ProviderHookSpec> = {
  deepseek: DEEPSEEK_HOOK,
  chatgpt: CHATGPT_HOOK,
  claude: CLAUDE_HOOK
}

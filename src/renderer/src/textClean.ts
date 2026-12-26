/** 正文清理也用于旧会话。只在代码以外清理网页残留，不改示例的缩进和空行。 */
interface CodeFence {
  start: number
  info: string
  marker: string
  quote: string
  indent: number
  body: number
  bodyEnd: number
  end: number
}

/** 只扫描可能的围栏行。长围栏里的短围栏、带语言名的行都不能提前闭合。 */
export function* codeFences(text: string): Generator<CodeFence> {
  if (!text.includes('```') && !text.includes('~~~')) return
  let open: CodeFence | undefined
  // 第二种开头兼容旧记录里紧跟在正文后的 ```lidow；普通行内反引号不处理。
  const lines = /^((?: {0,3}>)*)( {0,3})(`{3,}|~{3,})([^\r\n]*)|(?<!`)(```)([ \t]*(?:lidow|tool)(?=\s|复制下载|\{|$)[^\r\n]*)/gim
  for (const match of text.matchAll(lines)) {
    const quote = match[1] ?? ''
    const run = (match[3] ?? match[5])!
    const info = (match[4] ?? match[6])!.trim()
    const end = match.index + match[0].length
    if (open && match.index >= open.end) {
      yield open
      open = undefined
    }
    if (open) {
      if (info || !run.startsWith(open.marker) || Boolean(quote) !== Boolean(open.quote)) continue
      yield { ...open, bodyEnd: match.index, end }
      open = undefined
    } else if (run[0] !== '`' || !info.includes('`')) {
      let body = end + (text[end] === '\r' ? 1 : 0)
      if (text[body] === '\n') body++
      // 引用结束也会结束其中未闭合的围栏，不能让后续正文进入示例。
      let limit = text.length
      if (quote) {
        const outside = /^(?! {0,3}>|\n)/gm
        outside.lastIndex = body
        limit = outside.exec(text)?.index ?? limit
      }
      open = {
        start: match.index, info, marker: run, quote, indent: match[2]?.length ?? 0,
        body, bodyEnd: limit, end: limit
      }
    }
  }
  if (open) yield open
}

/** 显式协议块（包括残缺流）始终隐藏。普通代码里仅有同名字段不是调用。 */
function toolFence(text: string, fence: CodeFence): boolean {
  if (fence.quote) return false
  if (/^(?:lidow|tool)(?:\s|复制下载|\{|$)/i.test(fence.info)) return true
  const body = text.slice(fence.body, fence.bodyEnd)
  if (/^\s*lidow复制下载/i.test(body)) return true
  // 只有空语言或 JSON 的三反引号块可隐式调用；其他文档围栏可以直接演示协议。
  if (fence.marker !== '```' || !/^(?:json)?(?:复制下载)?$/i.test(fence.info)) return false
  if (!/^\s*(?:\w*复制下载\s*)?\{/.test(body) || !/"tool"\s*:/.test(body)) return false
  // 不反复 JSON.parse 正在流入的大段参数；闭合后核对顶层字段，兼容 parser 容忍的尾逗号。
  if (fence.bodyEnd === text.length) return true
  try {
    const obj = JSON.parse(body.slice(body.indexOf('{')).replace(/,\s*([}\]])/g, '$1'))
    // 隐式调用只认顶层 tool（与主进程 parser 一致）；示例里的 name、嵌套 tool 不算调用。
    return typeof obj.tool === 'string' && obj.tool.length > 0
  } catch {
    return /^\s*\{\s*"tool"\s*:\s*"/.test(body)
  }
}

/** 从调用开始按标签配对。容器、参数或嵌套调用未闭合时，不能把残余内容当正文。 */
function nativeEnd(text: string, start: number, inFence: (offset: number) => boolean): number {
  const tags = /<\s*(\/?)\s*(?:(?:[｜|]\s*){1,2}DSML\s*(?:[｜|]\s*){1,2})?(calls|invoke|parameter)\b([^<>]*)>/gi
  tags.lastIndex = start
  const stack: string[] = []
  let match: RegExpExecArray | null
  while ((match = tags.exec(text))) {
    if (inFence(match.index)) continue
    const tag = match[2]!.toLowerCase()
    if (!stack.length && (match.index !== start || tag === 'parameter')) break
    // 部分 DSML 的 </parameter> 没有斜杠。
    if (match[1] || (tag === 'parameter' && !match[3]!.trim() && stack.at(-1) === tag)) {
      if (stack.pop() !== tag) break
      if (!stack.length) return tags.lastIndex
    } else {
      stack.push(tag)
    }
  }
  return text.length
}

/** 只在命中时拼接未改动的区间。调用参数中可含整份 Markdown，按原文位置跨围栏跳过。 */
function cleanOutsideCode(text: string, tools: boolean): string {
  let result = ''
  let from = 0
  let cursor = 0
  // 正文和原生调用按同一顺序扫描，参数里的围栏也只遍历一次。
  const fences = codeFences(text)
  let next = fences.next()
  const inFence = (offset: number): boolean => {
    while (!next.done && next.value.end <= offset) next = fences.next()
    return !next.done && next.value.start <= offset
  }
  const remove = (start: number, end: number): void => {
    result += text.slice(from, start)
    from = end
    if (!result || result.endsWith('\n')) {
      if (text[from] === '\r') from++
      if (text[from] === '\n') from++
    }
  }
  // 跳过缩进代码与成对的行内反引号，避免把示例里的文字当作正文标记。
  const tokens = /^(?: {4}| {0,3}\t)[^\r\n]*|(?<!`)(`+)(?!`)[^\r\n]*?(?<!`)\1(?!`)|<\s*(?:(?:[｜|]\s*){1,2}DSML|calls\b|invoke\s+[^<>]*?\bname\s*=)|lidow复制下载|^ {0,3}已(?:深度)?思考[（(]用时[^）)\r\n]*[）)]|[ \t]?\[reference:\d+\]/gim
  const prose = (end: number): void => {
    if (cursor >= end) return
    const part = text.slice(cursor, end)
    tokens.lastIndex = 0
    let token: RegExpExecArray | null
    while ((token = tokens.exec(part))) {
      const value = token[0]
      if (token[1] || /^(?: {4}| {0,3}\t)/.test(value)) continue
      const at = cursor + token.index
      if (tools) {
        if (value.startsWith('<')) remove(at, nativeEnd(text, at, inFence))
        else if (/^lidow/i.test(value)) {
          // 缺开栏的旧记录：只认独立结束行，不在 JSON 字符串中途恢复正文。
          const close = /^ {0,3}`{3,}[ \t]*$/gm
          close.lastIndex = at
          remove(at, close.test(text) ? close.lastIndex : text.length)
        } else continue
      } else if (value.trimStart().startsWith('已')) {
        remove(at, text.length)
      } else if (value.includes('[')) {
        remove(at, at + value.length)
      } else continue
      tokens.lastIndex = from - cursor
    }
  }
  while (!next.done) {
    const fence = next.value
    prose(fence.start)
    if (from === text.length) return result.trimEnd()
    if (fence.start >= from && tools && toolFence(text, fence)) remove(fence.start, fence.end)
    cursor = fence.start < from ? from : fence.end
    // nativeEnd 可能已越过多个围栏，此时 next 正指向调用后的第一个围栏。
    if (next.value === fence) next = fences.next()
  }
  prose(text.length)
  return from === text.length ? result.trimEnd() : result + text.slice(from)
}

export function stripToolArtifacts(text: string): string {
  if (!/lidow复制下载|"tool"|(?:`{3}|~{3})[ \t]*(?:lidow|tool)|<|DSML/i.test(text)) return text.trim() ? text : ''
  return cleanOutsideCode(text, true)
}

/** 头部只在整条答复开头去掉一次，不吞下一行代码的缩进。 */
export function stripCitationMarkers(text: string): string {
  if (!/\[reference:|已(?:深度)?思考|搜索到/i.test(text)) return text.trim() ? text : ''
  const body = text
    .replace(/^(?:[ \t]*\r?\n)* {0,3}已(?:深度)?思考[（(]用时[^）)\r\n]*[）)][ \t]*(?:\r?\n)?/, '')
    .replace(/^(?:[ \t]*\r?\n)* {0,3}搜索到\s*\d+\s*个网页[ \t]*(?:\r?\n)?/, '')
  return cleanOutsideCode(body, false)
}

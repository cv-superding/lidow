// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@shared/types'
import { ChatPanel } from '@renderer/components/ChatPanel'
import { useStore } from '@renderer/store'

let root: Root
let container: HTMLDivElement
const session: Session = {
  id: 'sess_test', projectId: 'proj', title: '测试', providerId: 'deepseek',
  createdAt: 1, updatedAt: 1, compactedTurns: 0,
  turns: [{ id: 'question', role: 'user', text: '问题', ts: 1, status: 'done' }]
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('lidow', {
    invoke: async () => ({ options: [{ label: 'Local' }] }),
    onEvent: () => () => {}
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  useStore.setState({ activeSession: session, sessions: [session], pureMode: true, streamingText: '' })
  await act(async () => root.render(createElement(ChatPanel)))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useStore.setState(useStore.getInitialState(), true)
})

async function enterDraft(box: HTMLTextAreaElement, draft: string): Promise<void> {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => {
    setValue.call(box, draft)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function pressEnter(box: HTMLTextAreaElement, extra: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...extra }))
  })
}

async function stream(text: string): Promise<HTMLElement> {
  await act(async () => useStore.setState({ streamingText: text }))
  return container.querySelector<HTMLElement>('.streaming-body')!
}

describe('纯净模式长回复', () => {
  it('滚动窗口越过完整段落时，保留中间两段同文 Markdown 的节点和顺序', async () => {
    const prefix = '甲'.repeat(48) + '\n\n' + '乙'.repeat(50) + '\n\n'
    const middle = '**重复**\n\n**重复**\n\n'
    const initial = prefix + middle + '丙'.repeat(12000 - prefix.length - middle.length)
    const before = [...(await stream(initial)).querySelectorAll('strong')]
    expect(before).toHaveLength(2)
    const after = await stream(initial + '尾'.repeat(prefix.length))
    const marks = after.querySelectorAll('strong')
    expect(marks).toHaveLength(2)
    expect(marks[0]).toBe(before[0])
    expect(marks[1]).toBe(before[1])
    expect(after.textContent).not.toContain('甲')
    expect(after.textContent).toMatch(/尾{102}$/)
    const replacement = await stream('# 改写\n\n1. 第一项\n2. 第二项')
    expect(replacement.querySelectorAll('li')).toHaveLength(2)
    expect(replacement.querySelector('strong')).toBeNull()
  })

  it('长代码截到围栏中间仍以代码显示；闭合后正常渲染跟随的标题', async () => {
    const code = '```ts\n' + 'const a = 0;\n'.repeat(980) + '\n\n# 不是标题\n    return 42'
    const live = await stream(code)
    expect(live.querySelector('pre code')?.textContent).toContain('# 不是标题\n    return 42')
    expect(live.querySelector('h1')).toBeNull()
    const done = await stream(code + '\n```\n\n# 完成')
    expect(done.querySelector('pre code')?.textContent).toContain('    return 42')
    expect(done.querySelector('h1')?.textContent).toBe('完成')
  })

  it('先隐藏大段工具参数，再截取窗口；普通围栏、行内语法和表格仍可用', async () => {
    const intro = '正文[reference:1] `保留`\n\n| 列 |\n| --- |\n| 行 |'
    for (const marker of ['```lidow\n', '```tool\n', '<｜｜DSML｜｜invoke name="write">']) {
      const live = await stream(intro + '\n\n' + marker + '不应显示'.repeat(4000))
      expect(live.textContent).toContain('正文')
      expect(live.textContent).not.toMatch(/不应显示|reference|DSML/)
      expect(live.querySelector('code')?.textContent).toBe('保留')
      expect(live.querySelector('td')?.textContent).toBe('行')
    }
    expect((await stream('```js\nfoo()\n```')).querySelector('pre code')?.textContent).toContain('foo()')
  })

  it('滚动窗口保留长围栏、空行和代码缩进，落盘时恢复完整正文', async () => {
    const example = '首行\n\n\n    const a = 1;\n```\n# 仍在代码里'
    const text = '开场\n\n````md\n' + 'x'.repeat(12_100) + '\n' + example + '\n````\n\n**末尾**'
    const live = await stream(text)
    expect(live.querySelector('pre code')?.textContent?.endsWith(example + '\n')).toBe(true)
    expect(live.querySelector('strong')?.textContent).toBe('末尾')
    const turns = [...session.turns, { ...session.turns[0]!, id: 'a', role: 'assistant' as const, text }]
    await act(async () => useStore.setState({ activeSession: { ...session, turns }, streamingText: '' }))
    expect(container.querySelector('.streaming-body')).toBeNull()
    expect(container.querySelector('.turn-row .markdown-body p')?.textContent).toBe('开场')
    expect(container.querySelectorAll('.turn-row pre')).toHaveLength(1)
    expect(container.querySelector('pre code')?.textContent?.endsWith(example + '\n')).toBe(true)
  })

  it('纯文本变为 Markdown 时重新解析，链接、列表、公式均可显示', async () => {
    expect((await stream('已有文字')).querySelector('p')?.textContent).toBe('已有文字')
    const live = await stream('已有文字 **加粗**\n\n1. 第一项\n2. 第二项\n\nwww.example.org\n\n$x^2$')
    expect(live.querySelector('strong')?.textContent).toBe('加粗')
    expect(live.querySelectorAll('li')).toHaveLength(2)
    expect(live.querySelector('a')?.textContent).toBe('www.example.org')
    expect(live.querySelector('.katex')).not.toBeNull()
  })

  it('单行正文的转义、实体、删除线、邮件和有序列表仍走 Markdown 规则', async () => {
    expect((await stream('普通段落 123，继续')).querySelector('p')?.textContent).toBe('普通段落 123，继续')
    expect((await stream('a &amp; b')).querySelector('p')?.textContent).toBe('a & b')
    expect((await stream('\\*字面量\\*')).querySelector('p')?.textContent).toBe('*字面量*')
    expect((await stream('~~旧~~')).querySelector('del')?.textContent).toBe('旧')
    expect((await stream('a@example.org')).querySelector('a')?.getAttribute('href')).toBe('mailto:a@example.org')
    expect((await stream('3) 三')).querySelector('ol')?.start).toBe(3)
  })

  it('完整调用后保留后文，两个独立调用之间也保留正文；残缺调用只显示前文', async () => {
    const before = '前文\n\n'
    const call = '<invoke name="read"><parameter name="path">a.txt</parameter></invoke>'
    const after = '\n\n中间说明\n\n' + '<invoke name="read"><parameter name="path">b.txt</parameter></invoke>' + '\n\n最终结论'
    const complete = await stream(before + call + after)
    expect(complete.textContent).toContain('前文')
    expect(complete.textContent).toContain('中间说明')
    expect(complete.textContent).toContain('最终结论')
    expect(complete.textContent).not.toContain('a.txt')
    expect(complete.textContent).not.toContain('b.txt')

    const partial = await stream(before + call.slice(0, -8) + after)
    expect(partial.textContent).toContain('前文')
    expect(partial.textContent).not.toContain('中间说明')
    expect(partial.textContent).not.toContain('最终结论')
    expect(partial.textContent).not.toContain('a.txt')
  })

  it('真实代码里的同名工具字段和嵌套协议样例不被吞掉', async () => {
    const example = '```lidow\n{"tool":"read","input":{"path":"demo"}}\n```'
    const source = '````md\n' + '示'.repeat(12_100) + '\n' + example + '\n````\n\n完成'
    const live = await stream(source)
    expect(live.querySelector('pre code')?.textContent?.endsWith(example + '\n')).toBe(true)
    expect(live.textContent).toContain('完成')
  })

  it('窗口边缘扫过段落间的最后一个换行时，未截断的下一段不换节点', async () => {
    const prefix = '首段\n\n'
    const middle = '**保留**\n\n'
    const initial = prefix + middle + '文'.repeat(12000 - prefix.length - middle.length)
    const mark = (await stream(initial)).querySelector('strong')!
    const live = await stream(initial + '尾'.repeat(prefix.length - 1))
    expect(live.querySelector('strong') === mark).toBe(true)
  })

  it('窗口切进引用里的多行围栏，内部标题仍是代码，闭合后的正文正常', async () => {
    const text = '> ~~~~md\n> ' + '示'.repeat(12_100) + '\n> ```\n> # 代码标题\n> ~~~~\n\n# 尾部'
    const live = await stream(text)
    expect(live.querySelector('blockquote pre code')?.textContent?.endsWith('```\n# 代码标题\n')).toBe(true)
    expect(live.querySelector('h1')?.textContent).toBe('尾部')
  })

  it('缩进围栏只去掉行首的公共缩进，不吞窗口切口处的行内空格', async () => {
    const tail = '  续行\n  if ready:\n      start()\n   end\n  ```\n\n'
    const text = '  ```py\n' + 'x'.repeat(12_100) + tail + '尾'.repeat(12_000 - tail.length)
    const live = await stream(text)
    expect(live.querySelector('pre code')?.textContent).toBe('  续行\nif ready:\n    start()\n end\n')
  })

  it('思考、搜索头后面的缩进代码在流式及交接后保留，复制内容与可见正文一致', async () => {
    const code = '    if ready:\n        start()\n\n    finish()'
    const text = '已深度思考（用时 2 秒）\n搜索到 3 个网页\n' + code + '\n\n完成[reference:5]'
    const live = await stream(text)
    expect(live.querySelector('pre code')?.textContent).toBe('if ready:\n    start()\n\nfinish()\n')
    const turns = [...session.turns, { ...session.turns[0]!, id: 'a', role: 'assistant' as const, text }]
    await act(async () => useStore.setState({ activeSession: { ...session, turns }, streamingText: '' }))
    expect(container.querySelector('.turn-row pre code')?.textContent).toBe('if ready:\n    start()\n\nfinish()\n')
    const invoke = vi.spyOn(window.lidow, 'invoke').mockResolvedValue(false)
    await act(async () => container.querySelector<HTMLButtonElement>('.turn-row:last-child [title="复制"]')!.click())
    expect(invoke).toHaveBeenCalledWith('copyText', [code + '\n\n完成'])
  })

  it('输入法组合态和候选确认键不发送，普通回车仍提交草稿', async () => {
    const box = container.querySelector('textarea')!
    const send = vi.fn(async () => {})
    await act(async () => useStore.setState({ sendPrompt: send }))
    await enterDraft(box, '草稿')
    await pressEnter(box, { isComposing: true })
    await pressEnter(box, { keyCode: 229 })
    expect(send).not.toHaveBeenCalled()
    await pressEnter(box)
    expect(send).toHaveBeenCalledWith('草稿', [])
  })

  it('普通发送迟到失败时不覆盖新草稿，原输入框仍空时才恢复原文', async () => {
    const box = container.querySelector('textarea')!
    let reject!: (error: Error) => void
    const sendPrompt = () => new Promise<void>((_, fail) => { reject = fail })
    await act(async () => useStore.setState({ sendPrompt, notice: vi.fn() }))
    await enterDraft(box, '第一条')
    await pressEnter(box)
    await enterDraft(box, '新草稿')
    await act(async () => reject(new Error('合成失败')))
    expect(box.value).toBe('新草稿')
    await enterDraft(box, '    保留缩进')
    await pressEnter(box)
    await act(async () => reject(new Error('合成失败')))
    expect(box.value).toBe('    保留缩进')
  })

  it('/compact 慢返回不覆盖切换后的会话，同会话成功仍能更新', async () => {
    const box = container.querySelector('textarea')!
    const compacted = { ...session, compactedTurns: 1 }
    const other = { ...session, id: 'other' }
    let finish!: (value: Session) => void
    const pending = new Promise<Session>((resolve) => { finish = resolve })
    const invoke = vi.spyOn(window.lidow, 'invoke').mockReturnValueOnce(pending)
    await enterDraft(box, '/compact ')
    await pressEnter(box)
    expect(invoke).toHaveBeenCalledWith('compactSession', [session.id])
    await act(async () => useStore.setState({ activeSession: other }))
    await act(async () => finish(compacted))
    expect(useStore.getState().activeSession).toBe(other)
    invoke.mockResolvedValueOnce({ ...other, compactedTurns: 2 })
    await enterDraft(box, '/compact ')
    await pressEnter(box)
    expect(useStore.getState().activeSession?.compactedTurns).toBe(2)
  })

  it('/compact 执行期间切出再切回，同一 id 的新快照不能被旧结果覆盖', async () => {
    const box = container.querySelector('textarea')!
    let finish!: (value: Session) => void
    vi.spyOn(window.lidow, 'invoke').mockReturnValueOnce(new Promise<Session>((resolve) => { finish = resolve }))
    await enterDraft(box, '/compact ')
    await pressEnter(box)
    await act(async () => useStore.setState({ activeSession: { ...session, id: 'other' } }))
    const newer = { ...session, turns: [...session.turns, { ...session.turns[0]!, id: 'new', text: '新问题' }] }
    await act(async () => useStore.setState({ activeSession: newer }))
    await act(async () => finish({ ...session, compactedTurns: 1 }))
    expect(useStore.getState().activeSession).toBe(newer)
    expect(container.textContent).toContain('新问题')
  })

  it('/compact 失败仍提示且恢复空草稿，延迟失败不能覆盖新输入', async () => {
    const box = container.querySelector('textarea')!
    const notice = vi.fn()
    await act(async () => useStore.setState({ notice }))
    const invoke = vi.spyOn(window.lidow, 'invoke').mockRejectedValueOnce(new Error('合成失败'))
    await enterDraft(box, '/compact ')
    await pressEnter(box)
    expect(box.value.trim()).toBe('/compact')
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('合成失败'), 'error')
    let fail!: (reason: Error) => void
    invoke.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    await enterDraft(box, '/compact ')
    await pressEnter(box)
    await enterDraft(box, '新输入')
    await act(async () => fail(new Error('迟到')))
    expect(box.value).toBe('新输入')
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('迟到'), 'error')
  })

  it('同一帧内上翻不被贴底操作忽略；交接不抢滚动，点回到最新才跟随', async () => {
    const el = container.querySelector<HTMLElement>('.stable-gutter')!
    Object.defineProperties(el, { scrollHeight: { value: 3000 }, clientHeight: { value: 400 } })
    await stream('当前回答')
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    await act(async () => {
      el.scrollTop = 500
      el.dispatchEvent(new Event('scroll'))
    })
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[title="回到最新消息"]')!.click()
      el.scrollTop = 900
      el.dispatchEvent(new Event('scroll'))
    })
    const turns = [...session.turns, { ...session.turns[0]!, id: 'a', role: 'assistant' as const, text: '当前回答' }]
    await act(async () => useStore.setState({ activeSession: { ...session, turns }, streamingText: '' }))
    expect(el.scrollTop).toBe(900)
    await act(async () => el.querySelector<HTMLButtonElement>('[title="回到最新消息"]')!.click())
    expect(el.scrollTop).toBeGreaterThanOrEqual(2600)
    expect(el.style.overflowAnchor).toBe('none')
  })

  it('跟随最新内容时不锚定旧段落；上翻阅读不会把人拉回底部', async () => {
    const scroller = container.querySelector<HTMLElement>('.stable-gutter')!
    const initial = '第一段\n\n' + '段落内容\n\n'.repeat(30) + '甲'.repeat(12_000)
    await stream(initial)
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    expect(scroller.style.overflowAnchor).toBe('none')
    Object.defineProperties(scroller, {
      scrollHeight: { value: 3000 }, clientHeight: { value: 400 }
    })
    scroller.scrollTop = 800
    await act(async () => { scroller.dispatchEvent(new Event('scroll')) })
    expect(scroller.style.overflowAnchor).not.toBe('none')
    await stream(initial + '\n\n新的一段')
    expect(scroller.scrollTop).toBe(800)
    expect(scroller.textContent).toContain('回到最新')
  })

  it('工具轮短前缀不能吞掉刚落盘的长回答或把复制按钮留在工具轮', async () => {
    const prefix = '这是一段较长的中间说明'
    const tool = {
      ...session.turns[0]!, role: 'assistant' as const, id: 'tool', text: prefix,
      toolResults: [{ callId: 'c', name: 'read', output: '', ok: true, durationMs: 1 }]
    }
    const all = [...session.turns, tool]
    await act(async () => useStore.setState({ activeSession: { ...session, turns: all } }))
    const text = prefix + '\n\n' + '新'.repeat(12_100) + '\n\n**结论**'
    await stream(text)
    const turns = [...all, { ...session.turns[0]!, role: 'assistant' as const, id: 'final', text }]
    await act(async () => useStore.setState({ activeSession: { ...session, turns }, streamingText: '' }))
    expect(container.querySelector('.turn-row strong')?.textContent).toBe('结论')
    expect(container.textContent).toContain('执行工具 1 次')
    expect(container.querySelector('.turn-row:last-child [title="复制"]')).not.toBeNull()
  })

  it('输入和编辑历史时不遍历所有旧行，新消息仍能显示', async () => {
    let lookups = 0
    const old = { ...session.turns[0]!, get id() { lookups++; return 'question' } }
    const active = { ...session, turns: [old] }
    await act(async () => useStore.setState({ activeSession: active }))
    const box = container.querySelector('textarea')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    lookups = 0
    await act(async () => {
      setValue.call(box, '草稿')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(box.value).toBe('草稿')
    expect(lookups).toBe(0)
    await act(async () => container.querySelector<HTMLButtonElement>('[title="修改并重新发送"]')!.click())
    expect(box.value).toBe('问题')
    await act(async () => useStore.setState({
      activeSession: { ...active, turns: [old, { ...old, id: 'answer', text: '新回答', role: 'assistant' }] }
    }))
    expect(container.querySelector('.turn-row .markdown-body')?.textContent).toBe('新回答')
  })
})

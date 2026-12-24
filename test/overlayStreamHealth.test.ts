// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DomAdapter, OverlayCommand, OverlayEvent } from '@shared/types'

const electron = vi.hoisted(() => ({ send: vi.fn(), on: vi.fn(), expose: vi.fn() }))
vi.mock('electron', () => ({
  ipcRenderer: { send: electron.send, on: electron.on },
  contextBridge: { exposeInMainWorld: electron.expose }
}))

const adapter: DomAdapter = {
  input: ['textarea'], send: ['#send'], messages: ['main'], bubble: ['.reply'],
  streamingFlag: ['#stop'], newChat: [], loginFlag: [], strictBubble: true
}
let command: (event: unknown, cmd: OverlayCommand) => void
let notifyMutation: () => void
let bubble: HTMLElement
let listeners: { target: EventTarget; type: string; listener: EventListenerOrEventListenerObject; options?: boolean | AddEventListenerOptions }[]

function events(type: OverlayEvent['type']): OverlayEvent[] {
  return electron.send.mock.calls
    .filter(([channel, event]) => channel === 'lidow:overlay' && event.type === type)
    .map(([, event]) => event as OverlayEvent)
}

function capture(captureState: 'active' | 'idle' | 'unavailable', progressed = false, sessionId = 'sess_test'): void {
  command({}, { kind: 'capture-state', captureState, progressed, sessionId } as OverlayCommand)
}

function generating(): HTMLButtonElement {
  const stop = document.createElement('button')
  stop.id = 'stop'
  stop.textContent = 'Stop'
  document.body.appendChild(stop)
  return stop
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  vi.resetModules()
  vi.clearAllMocks()
  document.body.innerHTML = '<main><div class="reply">previous answer</div></main><textarea></textarea><button id="send">Send</button>'
  const callbacks = new Set<() => void>()
  vi.stubGlobal('MutationObserver', class {
    constructor(private callback: () => void) {}
    observe(): void { callbacks.add(this.callback) }
    disconnect(): void { callbacks.delete(this.callback) }
  })
  notifyMutation = () => callbacks.forEach((callback) => callback())
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20,
    toJSON: () => ({})
  })
  listeners = []
  for (const target of [window, document]) {
    const add = target.addEventListener.bind(target)
    vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, options) => {
      if (listener) listeners.push({ target, type, listener, options })
      add(type, listener, options)
    })
  }
  await import('../src/preload/overlay')
  command = electron.on.mock.calls.find(([name]) => name === 'lidow:overlay-cmd')![1]
  command({}, { kind: 'configure', adapter, sessionId: 'sess_test' })
  bubble = document.querySelector<HTMLElement>('.reply')!
  electron.send.mockClear()
})
afterEach(() => {
  for (const { target, type, listener, options } of listeners) target.removeEventListener(type, listener, options)
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('原生采集健康信号与 DOM 兼容模式', () => {
  it('纯净模式暂停网页装饰和账号全页扫描，切回网页恢复且不重配消息基线', async () => {
    vi.stubGlobal('location', new URL('https://chat.deepseek.com/a/chat/s/test'))
    command({}, { kind: 'view-mode', pure: true })
    await vi.advanceTimersByTimeAsync(1100)
    const query = vi.spyOn(document, 'querySelectorAll')
    const single = vi.spyOn(document, 'querySelector')
    capture('active', true)
    for (let i = 0; i < 6; i++) {
      capture('active', true)
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(query).not.toHaveBeenCalledWith('button, a, [role="button"], span, div')
    expect(query).not.toHaveBeenCalledWith('div,section,dialog')
    expect(query).not.toHaveBeenCalledWith('.ds-message')
    expect(single).not.toHaveBeenCalledWith('.ds-virtual-list-visible-items')
    expect(events('stream-heartbeat').length).toBeGreaterThan(0)
    command({}, { kind: 'view-mode', pure: false })
    await vi.advanceTimersByTimeAsync(1800)
    expect(query).toHaveBeenCalledWith('button, a, [role="button"], span, div')
    expect(single).toHaveBeenCalledWith('.ds-virtual-list-visible-items')
  })

  it('健康流连续 500 次页面变化不做停止按钮查询或延迟正文提取', async () => {
    capture('active', true)
    const query = vi.spyOn(document, 'querySelectorAll')
    for (let i = 0; i < 500; i++) notifyMutation()
    await vi.advanceTimersByTimeAsync(100)
    expect(query).not.toHaveBeenCalledWith('#stop')
    expect(query).not.toHaveBeenCalledWith('.reply')
  })

  it('不向主世界暴露任何网络桥', () => {
    expect(electron.expose).not.toHaveBeenCalled()
  })

  it.each(['chatgpt.com', 'chat.deepseek.com', 'yuanbao.tencent.com', 'claude.ai'])('%s 健康采集期间零正文克隆，且不从 preload 重发网络正文', async (hostname) => {
    vi.stubGlobal('location', new URL(`https://${hostname}/chat/test`))
    command({}, { kind: 'configure', adapter, sessionId: 'sess_test' })
    generating()
    const clone = vi.spyOn(HTMLElement.prototype, 'cloneNode')
    capture('active', true)
    for (let i = 0; i < 5; i++) {
      bubble.textContent = `answer ${i}`
      notifyMutation()
      await vi.advanceTimersByTimeAsync(200)
    }
    expect(clone).not.toHaveBeenCalled()
    expect(events('net-stream')).toEqual([])
    expect(events('net-response')).toEqual([])
    expect(events('stream-chunk')).toEqual([])
  })

  it('无后续 mutation 时，原生采集沉默后最多 2.5 秒主动恢复正文检查', async () => {
    generating()
    const clone = vi.spyOn(HTMLElement.prototype, 'cloneNode')
    capture('active', true)
    bubble.textContent = 'DOM fallback'
    await vi.advanceTimersByTimeAsync(1499)
    expect(clone).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1001)
    expect(clone).toHaveBeenCalled()
    expect(events('stream-chunk')).toContainEqual({ type: 'stream-chunk', text: 'DOM fallback' })
  })

  it.each(['idle', 'unavailable'] as const)('%s 立即撤销健康状态并恢复 DOM，不必等下一次 mutation', async (state) => {
    generating()
    capture('active', true)
    bubble.textContent = 'restored answer'
    const clone = vi.spyOn(HTMLElement.prototype, 'cloneNode')
    capture(state)
    await vi.advanceTimersByTimeAsync(1400)
    expect(clone).toHaveBeenCalled()
    expect(events('stream-chunk')).toContainEqual({ type: 'stream-chunk', text: 'restored answer' })
  })

  it('无 hook 的默认兼容模式将高频正文 mutation 限为每秒一次', async () => {
    generating()
    const clone = vi.spyOn(HTMLElement.prototype, 'cloneNode')
    for (let i = 0; i < 40; i++) {
      bubble.textContent = `DOM ${i}`
      notifyMutation()
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(clone.mock.calls.length).toBeGreaterThan(0)
    expect(clone.mock.calls.length).toBeLessThanOrEqual(2)
    expect(events('stream-chunk').length).toBeGreaterThan(0)
  })

  it('请求 active 但没有正文进展时仍发生成心跳，不取得 DOM 健康豁免', async () => {
    const clone = vi.spyOn(HTMLElement.prototype, 'cloneNode')
    capture('active', false)
    bubble.textContent = 'reply without network progress'
    notifyMutation()
    await vi.advanceTimersByTimeAsync(1400)
    expect(clone).toHaveBeenCalled()
    expect(events('stream-chunk')).toContainEqual({ type: 'stream-chunk', text: 'reply without network progress' })
    await vi.advanceTimersByTimeAsync(600)
    expect(events('stream-heartbeat')).toHaveLength(1)
  })

  it('长思考只有健康信号也保留两秒心跳，不生成正文、不克隆、不提前收尾', async () => {
    const clone = vi.spyOn(HTMLElement.prototype, 'cloneNode')
    for (let i = 0; i < 20; i++) {
      capture('active', true)
      notifyMutation()
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(clone).not.toHaveBeenCalled()
    expect(events('stream-heartbeat')).toHaveLength(10)
    expect(events('stream-chunk')).toEqual([])
    expect(events('stream-end')).toEqual([])
  })

  it('重复非 progress 帧不能推迟 1.5 秒后的 DOM 兜底', async () => {
    generating()
    capture('active', true)
    const clone = vi.spyOn(HTMLElement.prototype, 'cloneNode')
    bubble.textContent = 'stalled capture fallback'
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(500)
      capture('active', false)
      notifyMutation()
    }
    expect(clone).toHaveBeenCalled()
    expect(events('stream-chunk')).toContainEqual({ type: 'stream-chunk', text: 'stalled capture fallback' })
  })

  it('非 progress 帧不能取消已安排的 DOM 稳定期收尾', async () => {
    capture('active', false)
    bubble.textContent = 'completed fallback'
    notifyMutation()
    for (let i = 0; i < 8; i++) {
      await vi.advanceTimersByTimeAsync(500)
      capture('active', false)
    }
    expect(events('stream-end')).toContainEqual({ type: 'stream-end', text: 'completed fallback' })
  })

  it('跨 session 的 active 不能抑制当前 DOM 兜底', async () => {
    generating()
    capture('active', true, 'sess_old')
    const clone = vi.spyOn(HTMLElement.prototype, 'cloneNode')
    bubble.textContent = 'current session'
    notifyMutation()
    await vi.advanceTimersByTimeAsync(1400)
    expect(clone).toHaveBeenCalled()
    expect(events('stream-chunk')).toContainEqual({ type: 'stream-chunk', text: 'current session' })
  })

  it('跨 session 的 idle/unavailable 不能撤销当前健康状态', async () => {
    capture('active', true)
    capture('idle', false, 'sess_old')
    capture('unavailable', false, 'sess_old')
    const clone = vi.spyOn(HTMLElement.prototype, 'cloneNode')
    bubble.textContent = 'current native reply'
    notifyMutation()
    await vi.advanceTimersByTimeAsync(1400)
    expect(clone).not.toHaveBeenCalled()
  })

  it('configure 切换 session 会清掉上一会话的健康状态及迟到信号', async () => {
    capture('active', true)
    command({}, { kind: 'configure', adapter, sessionId: 'sess_new' })
    capture('active', true, 'sess_test')
    generating()
    bubble.textContent = 'new binding fallback'
    const clone = vi.spyOn(HTMLElement.prototype, 'cloneNode')
    notifyMutation()
    await vi.advanceTimersByTimeAsync(1400)
    expect(clone).toHaveBeenCalled()
    expect(events('stream-chunk')).toContainEqual({ type: 'stream-chunk', text: 'new binding fallback' })
  })

  it('原生收尾不能把页面上一轮的旧 DOM 冒充成本轮正文', async () => {
    capture('active', false)
    capture('active', true)
    await vi.advanceTimersByTimeAsync(300)
    capture('idle')
    notifyMutation()
    await vi.advanceTimersByTimeAsync(5000)
    expect(events('stream-chunk')).toEqual([])
    expect(events('stream-end')).toEqual([])
    expect(events('stream-heartbeat')).toEqual([])
  })

  it('兼容模式没有内容时也只用停止标志维持两秒心跳', async () => {
    generating()
    await vi.advanceTimersByTimeAsync(6000)
    expect(events('stream-heartbeat')).toHaveLength(3)
    expect(events('stream-end')).toEqual([])
  })

  it('发送的首次 DOM 基线不能把旧回答当新回答，但新增同文气泡必须接收', async () => {
    command({}, { kind: 'send', text: 'question' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(events('send-result')).toContainEqual({ type: 'send-result', ok: true })
    expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe('question')
    generating()
    notifyMutation()
    await vi.advanceTimersByTimeAsync(1400)
    expect(events('stream-chunk')).toEqual([])
    const reply = document.createElement('div')
    reply.className = 'reply'
    reply.textContent = 'previous answer'
    document.querySelector('main')!.appendChild(reply)
    notifyMutation()
    await vi.advanceTimersByTimeAsync(1400)
    expect(events('stream-chunk')).toContainEqual({ type: 'stream-chunk', text: 'previous answer' })
  })

  it('ChatGPT 首次发送保留 DOM 计数基线，新建同文回复必须作为新一轮上报', async () => {
    vi.stubGlobal('location', new URL('https://chatgpt.com/c/test-session'))
    bubble.setAttribute('data-message-author-role', 'assistant')
    command({}, { kind: 'configure', adapter, sessionId: 'sess_test' })
    command({}, { kind: 'send', text: 'question' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(events('send-result')).toContainEqual({ type: 'send-result', ok: true })
    generating()
    notifyMutation()
    await vi.advanceTimersByTimeAsync(1400)
    expect(events('stream-chunk')).toEqual([])
    const reply = bubble.cloneNode(true)
    document.querySelector('main')!.appendChild(reply)
    notifyMutation()
    await vi.advanceTimersByTimeAsync(1400)
    expect(events('stream-chunk')).toContainEqual({ type: 'stream-chunk', text: 'previous answer' })
  })

  it('DOM 收尾等待期间退回历史气泡时不能上报旧回答', async () => {
    bubble.textContent = 'temporary current reply'
    notifyMutation()
    await vi.advanceTimersByTimeAsync(1400)
    expect(events('stream-chunk')).toContainEqual({ type: 'stream-chunk', text: 'temporary current reply' })
    bubble.textContent = 'previous answer'
    await vi.advanceTimersByTimeAsync(2000)
    expect(events('stream-end')).toEqual([])
  })

  it('原生健康信号接管时必须取消尚未发出的 DOM chunk 与稳定期收尾', async () => {
    bubble.textContent = 'DOM interim'
    notifyMutation()
    await vi.advanceTimersByTimeAsync(1000)
    capture('active', true)
    await vi.advanceTimersByTimeAsync(1000)
    capture('active', true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(events('stream-chunk')).toEqual([])
    expect(events('stream-end')).toEqual([])
  })

  it('首次 active 的 1.5 秒等待期内须等 idle 才允许发送，不能向长思考中插话', async () => {
    capture('active', false)
    command({}, { kind: 'send', text: 'next question' })
    await vi.advanceTimersByTimeAsync(1400)
    expect(events('send-result')).toEqual([])
    expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe('')
    capture('idle')
    await vi.advanceTimersByTimeAsync(2000)
    expect(events('send-result')).toContainEqual({ type: 'send-result', ok: true })
    expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe('next question')
  })

  it('首次 active 无进展超时须主动读 DOM 并清除假 busy，重复控制帧不能复活它', async () => {
    const clone = vi.spyOn(HTMLElement.prototype, 'cloneNode')
    capture('active', false)
    await vi.advanceTimersByTimeAsync(1499)
    expect(clone).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2)
    expect(clone).toHaveBeenCalled()
    for (let i = 0; i < 3; i++) {
      capture('active', false)
      await vi.advanceTimersByTimeAsync(300)
    }
    expect(events('stream-heartbeat')).toEqual([])
    command({}, { kind: 'send', text: 'after stale capture' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(events('send-result')).toContainEqual({ type: 'send-result', ok: true })
    expect(events('user-message')).toEqual([])
  })

  it('正文合并计时期间停止命令立即点击平台停止按钮', async () => {
    const stop = generating()
    const click = vi.fn()
    stop.addEventListener('click', click)
    capture('active', true)
    notifyMutation()
    command({}, { kind: 'stop' })
    expect(click).toHaveBeenCalledTimes(1)
    expect(events('net-stream')).toEqual([])
    expect(events('net-response')).toEqual([])
  })

  function composerForm(): { form: HTMLFormElement; input: HTMLTextAreaElement; button: HTMLButtonElement } {
    const form = document.createElement('form')
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    const button = document.querySelector<HTMLButtonElement>('#send')!
    button.type = 'submit'
    form.append(input, button)
    document.body.append(form)
    form.addEventListener('submit', (event) => event.preventDefault())
    return { form, input, button }
  }

  it('重复 configure 仍只安装一次捕获监听，Enter 在网页清空输入前上报原文', () => {
    for (let i = 0; i < 3; i++) command({}, { kind: 'configure', adapter, sessionId: 'sess_test' })
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    input.value = '  网页直接提问\n保持格式  '
    input.addEventListener('keydown', () => { input.value = '' })
    const key = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    input.dispatchEvent(key)
    expect(events('user-message')).toEqual([{ type: 'user-message', text: '  网页直接提问\n保持格式  ' }])
    expect(key.defaultPrevented).toBe(false)
    expect(events('net-stream')).toEqual([])
    const keydownListeners = listeners.filter(({ target, type, options }) => target === document && type === 'keydown' && options === true)
    expect(keydownListeners).toHaveLength(1)
  })

  it.each([
    { shiftKey: true }, { isComposing: true }, { keyCode: 229 }, { repeat: true }
  ])('Shift/IME/按住 Enter 不当成发送（%j）', (options) => {
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    input.value = '草稿'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options }))
    expect(events('user-message')).toEqual([])
    expect(input.value).toBe('草稿')
  })

  it('composition 生命周期内不误报 Enter，结束后普通 Enter 可以发送', () => {
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    input.value = '中文输入'
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(events('user-message')).toEqual([])
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(events('user-message')).toEqual([{ type: 'user-message', text: '中文输入' }])
  })

  it('send 子节点真实点击与默认 submit 只记一次，同文下一轮可再发，输入不被修改', async () => {
    const { form, input, button } = composerForm()
    button.innerHTML = '<span>Send</span>'
    const submitted = vi.fn()
    form.addEventListener('submit', submitted)
    input.value = 'same question'
    button.firstElementChild!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    expect(submitted).toHaveBeenCalledTimes(1)
    expect(events('user-message')).toEqual([{ type: 'user-message', text: 'same question' }])
    expect(input.value).toBe('same question')
    await vi.advanceTimersByTimeAsync(0)
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    expect(events('user-message')).toEqual([
      { type: 'user-message', text: 'same question' }, { type: 'user-message', text: 'same question' }
    ])
  })

  it('独立表单 submit 读取 composer，Enter 随后的 submit 去重，无关表单不记', async () => {
    const { form, input, button } = composerForm()
    input.value = 'form question'
    form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: button }))
    expect(events('user-message')).toEqual([{ type: 'user-message', text: 'form question' }])
    await vi.advanceTimersByTimeAsync(0)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: button }))
    const other = document.createElement('form')
    document.body.append(other)
    other.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }))
    expect(events('user-message')).toHaveLength(2)
  })

  it('contenteditable 内部子节点的 Enter 也读取 adapter.input，不监听普通 input/change', () => {
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    editor.innerHTML = '<span>富文本问题</span>'
    document.body.append(editor)
    command({}, { kind: 'configure', adapter: { ...adapter, input: ['[contenteditable="true"]'] }, sessionId: 'sess_test' })
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    editor.dispatchEvent(new Event('change', { bubbles: true }))
    expect(events('user-message')).toEqual([])
    editor.firstElementChild!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(events('user-message')).toEqual([{ type: 'user-message', text: '富文本问题' }])
    expect(editor.textContent).toBe('富文本问题')
  })

  it('程序化 cmd send 的内部 click 及默认 submit 不冒充用户，随后真实 Enter 仍可同文发送', async () => {
    const { input } = composerForm()
    command({}, { kind: 'send', text: 'Lidow protocol' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(events('send-result')).toContainEqual({ type: 'send-result', ok: true })
    expect(events('user-message')).toEqual([])
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(events('user-message')).toEqual([{ type: 'user-message', text: 'Lidow protocol' }])
  })

  it('程序化 cmd send 的 Enter 兜底及其 submit 不冒充网页用户', async () => {
    const { form, input } = composerForm()
    command({}, { kind: 'configure', adapter: { ...adapter, send: [] }, sessionId: 'sess_test' })
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }))
    })
    command({}, { kind: 'send', text: 'Lidow fallback' })
    await vi.advanceTimersByTimeAsync(4000)
    expect(events('send-result')).toContainEqual({ type: 'send-result', ok: true })
    expect(events('user-message')).toEqual([])
  })

  it('不匹配 composer 的回车、空文本和不可用 send 点击均不记作用户消息', () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    input.value = '   '
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    input.value = 'draft'
    const button = document.querySelector<HTMLButtonElement>('#send')!
    button.disabled = true
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(events('user-message')).toEqual([])
    expect(input.value).toBe('draft')
  })
})

import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OverlayEvent } from '@shared/types'

// 仅模拟 Electron 边界；用真实的 NativeStream → NativeCapture → OverlayManager。
const ipc = vi.hoisted(() => ({ listen: vi.fn(), targets: new Map<number, unknown>() }))
vi.mock('electron', () => ({
  ipcMain: { on: ipc.listen },
  webContents: { fromId: (id: number) => ipc.targets.get(id) }
}))
import { OverlayManager } from '@main/bridge/overlayManager'

const frame = (v: unknown) => `data: ${JSON.stringify({ v })}\n\n`
const done = 'data: [DONE]\n\n'
const tick = () => vi.advanceTimersByTimeAsync(0)

function setup(native = true) {
  const manager = new OverlayManager()
  const dispatch = ipc.listen.mock.calls.at(-1)![1]
  const cdp = Object.assign(new EventEmitter(), {
    isAttached: () => true,
    sendCommand: vi.fn(async () => ({ bufferedData: '' }))
  })
  const target = Object.assign(new EventEmitter(), {
    id: 7, debugger: cdp, isDestroyed: () => false, isLoading: vi.fn(() => false), send: vi.fn()
  })
  ipc.targets.set(7, target)
  const page = (payload: OverlayEvent) => dispatch({ sender: target }, payload)
  const net = (method: string, requestId: string, fields = {}) =>
    cdp.emit('message', {}, `Network.${method}`, { requestId, ...fields })
  const start = async (id: string) => {
    net('requestWillBeSent', id, { request: { method: 'POST', url: 'https://chat.deepseek.com/api/v0/chat/completion' } })
    net('responseReceived', id, { response: { status: 200, mimeType: 'text/event-stream' } })
    await tick()
  }
  const data = (id: string, sse: string) => net('dataReceived', id, { data: Buffer.from(sse).toString('base64') })
  const wait = async (sid = 'a') => {
    const chunk = vi.fn(), result = vi.fn()
    void manager.awaitReply(sid, chunk).then(result, result)
    await tick()
    return { chunk, result }
  }
  const stream = vi.fn(), think = vi.fn(), reply = vi.fn(), snapshot = vi.fn(), usage = vi.fn()
  manager.onPageStream = stream
  manager.setThinkChunkHandler(think)
  manager.setPageReplyHandler(reply)
  manager.setPageSnapshotHandler(snapshot)
  manager.setTokenUsageHandler(usage)
  manager.bindSession('a', 7)
  page({ type: 'ready' })
  if (native) manager.configureNativeCapture('a', 'deepseek')
  return { manager, target, page, net, start, data, wait, stream, think, reply, snapshot, usage }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); ipc.targets.clear(); ipc.listen.mockClear() })

describe('回复轮次的归属和收尾', () => {
  it('无原生采集时首轮 DOM 片段、心跳和收尾都能到达等待方', async () => {
    const h = setup(false)
    const w = await h.wait()
    h.page({ type: 'stream-start' })
    h.page({ type: 'stream-chunk', text: '正文' })
    h.page({ type: 'stream-heartbeat' })
    h.page({ type: 'stream-end', text: '正文完成' })
    await vi.advanceTimersByTimeAsync(3000)
    expect(w.chunk.mock.calls.map(([text]) => text)).toEqual(['正文', '正文', '正文完成'])
    expect(w.result).toHaveBeenCalledExactlyOnceWith('正文完成')
  })

  it('网页直发新一轮时，未结束的旧请求不抢答，同文思考可以再次上报', async () => {
    const h = setup()
    const think = frame({ response: { fragments: [{ type: 'THINK', content: '推理' }] } })
    const answer = 'data: {"p":"response/fragments","o":"APPEND","v":[{"type":"RESPONSE","content":"正文"}]}\n\n'
    h.page({ type: 'user-message', text: '提问' })
    await h.start('one')
    h.data('one', think + answer)
    h.page({ type: 'stream-end', text: '正文' })
    h.page({ type: 'user-message', text: '提问' })
    await h.start('two')
    h.data('one', frame('旧尾帧') + done)
    h.data('two', think + answer + done)
    expect(h.think.mock.calls).toEqual([['a', '推理'], ['a', '推理']])
    expect(h.reply.mock.calls).toEqual([['a', '正文'], ['a', '正文']])
  })

  it.each(['换绑', '解绑后重绑', '整页导航'])('%s 必须解除旧等待、撤销兜底和清空旧回复', async mode => {
    const h = setup()
    const old = await h.wait()
    await h.start('old')
    h.page({ type: 'stream-end', text: '旧正文' })
    const sid = mode === '整页导航' ? 'a' : 'b'
    if (mode === '整页导航') {
      h.target.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
      h.target.emit('dom-ready')
    } else {
      if (mode === '解绑后重绑') h.manager.unbindSession('a')
      h.manager.bindSession(sid, 7)
      h.manager.configureNativeCapture(sid, 'deepseek')
    }
    const next = await h.wait(sid)
    await h.start('new')
    await vi.advanceTimersByTimeAsync(3100)
    h.data('new', frame('新正文') + done)
    await tick()
    expect(old.result).toHaveBeenCalledExactlyOnceWith(expect.any(Error))
    expect(next.result).toHaveBeenCalledExactlyOnceWith('新正文')
    expect(h.reply).not.toHaveBeenCalled()
  })

  it('同一绑定、子框架和文档内导航不打断进行中的回复', async () => {
    const h = setup()
    const w = await h.wait()
    await h.start('old')
    h.manager.bindSession('a', 7)
    h.target.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
    h.target.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    h.data('old', frame('正常回复') + done)
    await tick()
    expect(w.result).toHaveBeenCalledExactlyOnceWith('正常回复')
  })

  it('换绑后不继承旧会话的停止状态和累计用量', async () => {
    const h = setup()
    const answer = frame('相同回复') + 'data: {"p":"accumulated_token_usage","v":20}\n\n' + done
    await h.start('old')
    h.data('old', answer)
    h.manager.suppressPage('a')
    h.manager.bindSession('b', 7)
    h.manager.configureNativeCapture('b', 'deepseek')
    await h.start('new')
    h.data('new', answer)
    expect(h.reply.mock.calls).toEqual([['a', '相同回复'], ['b', '相同回复']])
    expect(h.usage.mock.calls).toEqual([['a', 20], ['b', 20]])
  })

  it.each(['停止', '换绑'])('页面尚在加载时%s，不再下发旧发送命令', async action => {
    const h = setup()
    h.target.isLoading.mockReturnValue(true)
    const sent = vi.fn()
    void h.manager.sendToPage('a', '排队消息').then(sent, sent)
    await tick()
    if (action === '停止') {
      h.manager.suppressPage('a')
      h.manager.abortReply('a')
    } else h.manager.bindSession('b', 7)
    h.target.isLoading.mockReturnValue(false)
    await vi.advanceTimersByTimeAsync(200)
    expect(h.target.send).not.toHaveBeenCalledWith('lidow:overlay-cmd', { kind: 'send', text: '排队消息' })
    expect(sent).toHaveBeenCalledExactlyOnceWith(expect.any(Error))
  })

  it('本地停止后，旧请求不能在下一次网页直发时复活，停止期间也不补快照', async () => {
    const h = setup()
    await h.start('old')
    h.manager.suppressPage('a')
    h.manager.abortReply('a')
    h.page({ type: 'page-snapshot', text: '停止前的残片' })
    h.page({ type: 'user-message', text: '新问题' })
    await h.start('new')
    h.data('old', frame('旧正文') + done)
    h.data('new', frame('新正文') + done)
    expect(h.reply.mock.calls).toEqual([['a', '新正文']])
    expect(h.stream.mock.calls.every(([, text]) => text === '新正文')).toBe(true)
    expect(h.snapshot).not.toHaveBeenCalled()
  })

  it('网页停止清除 DOM 收尾定时器，不把旧内容交给下一轮等待方', async () => {
    const h = setup()
    const first = await h.wait()
    await h.start('old')
    h.page({ type: 'stream-end', text: '旧正文' })
    h.net('loadingFailed', 'old', { canceled: true })
    await tick()
    expect(first.result).toHaveBeenCalledWith(expect.objectContaining({ message: '用户在网页侧停止了生成' }))
    const next = await h.wait()
    await h.start('new')
    await vi.advanceTimersByTimeAsync(3100)
    h.data('new', frame('新正文') + done)
    await tick()
    expect(next.result).toHaveBeenCalledExactlyOnceWith('新正文')
    expect(h.reply).not.toHaveBeenCalled()
  })

  it('DOM 先报结束、原生又有进展时，等待方继续收片段且不走网页直发', async () => {
    const h = setup()
    const w = await h.wait()
    await h.start('sse')
    h.page({ type: 'stream-end', text: '过早的 DOM 结尾' })
    h.data('sse', frame('仍在生成'))
    await vi.advanceTimersByTimeAsync(3100)
    h.data('sse', frame('，现在结束') + done)
    await tick()
    expect(w.result).toHaveBeenCalledExactlyOnceWith('仍在生成，现在结束')
    expect(w.chunk).toHaveBeenCalledWith('仍在生成', expect.any(Number))
    expect(h.stream).not.toHaveBeenCalled()
    expect(h.reply).not.toHaveBeenCalled()
  })

  it('DOM 兜底已交付后，相同的原生尾帧不会恢复流式显示', async () => {
    const h = setup()
    const w = await h.wait()
    await h.start('sse')
    h.page({ type: 'stream-end', text: '相同正文' })
    await vi.advanceTimersByTimeAsync(3100)
    expect(w.result).toHaveBeenCalledWith('相同正文')
    h.data('sse', frame('相同正文') + done)
    expect(h.stream).not.toHaveBeenCalled()
    expect(h.reply).not.toHaveBeenCalled()
  })

  it('看门狗以现有正文收尾后，DOM 补绘和原生尾帧不再接管', async () => {
    const h = setup()
    const w = await h.wait()
    await h.start('old')
    h.data('old', frame('已有正文'))
    expect(h.manager.finishReply('a', '已有正文')).toBe(true)
    await tick()
    expect(w.result).toHaveBeenCalledWith('已有正文')
    h.manager.abandonReply('a') // loop 的 finally
    h.page({ type: 'stream-chunk', text: '已有正文 复制' })
    h.page({ type: 'stream-end', text: '已有正文 复制' })
    h.data('old', done)
    expect(h.stream).not.toHaveBeenCalled()
    expect(h.reply).not.toHaveBeenCalled()
    await h.start('next')
    h.data('next', frame('最终阶段') + done)
    expect(h.reply).toHaveBeenCalledExactlyOnceWith('a', '最终阶段')
  })

  it('放弃等待会清掉十分钟超时；旧请求不能抢答重试', async () => {
    const h = setup()
    const first = await h.wait()
    await h.start('old')
    h.manager.abandonReply('a')
    const next = await h.wait()
    await h.start('new')
    h.data('old', frame('迟到旧答') + done)
    h.data('new', frame('重试成功') + done)
    await vi.advanceTimersByTimeAsync(200)
    expect(next.result).toHaveBeenCalledExactlyOnceWith('重试成功')
    expect(first.result).toHaveBeenCalledWith(expect.any(Error))
    expect(h.reply).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('等待超时后旧回复不能转成网页直发', async () => {
    const h = setup()
    const w = await h.wait()
    await h.start('old')
    await vi.advanceTimersByTimeAsync(600_000)
    expect(w.result).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('超时') }))
    h.manager.abandonReply('a')
    h.data('old', frame('迟到旧答') + done)
    h.page({ type: 'stream-end', text: '迟到旧答' })
    expect(h.reply).not.toHaveBeenCalled()
    expect(h.stream).not.toHaveBeenCalled()
  })

  it('软错误后的 DOM 开始和心跳只续期，静默满宽限仍唤醒等待方', async () => {
    const h = setup()
    const w = await h.wait()
    await h.start('sse')
    h.data('sse', done)
    h.page({ type: 'stream-start' })
    await vi.advanceTimersByTimeAsync(15_000)
    h.page({ type: 'stream-heartbeat' })
    await vi.advanceTimersByTimeAsync(19_999)
    expect(w.result).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(w.result).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('empty') }))
    h.page({ type: 'stream-end', text: '超时后的残片' })
    expect(h.reply).not.toHaveBeenCalled()
  })

  it('宽限期内 DOM 正常收尾仍能交付正文', async () => {
    const h = setup()
    const w = await h.wait()
    await h.start('sse')
    h.data('sse', done)
    h.page({ type: 'stream-start' })
    h.page({ type: 'stream-end', text: '页面补全' })
    await vi.advanceTimersByTimeAsync(21_000)
    expect(w.result).toHaveBeenCalledExactlyOnceWith('页面补全')
    expect(h.reply).not.toHaveBeenCalled()
  })

  it.each(['net-error', 'net-response'] as const)('%s 硬错误后不把 DOM 的半截内容当作网页直发', async type => {
    const h = setup()
    const w = await h.wait()
    if (type === 'net-error') {
      await h.start('sse')
      h.data('sse', frame('半截') + 'event: error\ndata: {}\n\n')
    } else h.page({ type, status: 'error', reason: 'server_error', text: '半截' })
    await tick()
    expect(w.result).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('server_error') }))
    h.page({ type: 'stream-start' })
    h.page({ type: 'stream-chunk', text: '半截' })
    h.page({ type: 'stream-end', text: '半截' })
    expect(h.reply).not.toHaveBeenCalled()
    expect(h.stream).not.toHaveBeenCalled()
  })
})

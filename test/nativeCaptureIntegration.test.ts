import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OverlayEvent } from '@shared/types'

const mocks = vi.hoisted(() => ({
  listen: vi.fn(),
  targets: new Map<number, unknown>(),
  captures: [] as { options: { emit: (event: OverlayEvent) => void; state: (state: 'active' | 'idle' | 'unavailable', progressed?: boolean) => void }; start: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }[]
}))
vi.mock('electron', () => ({
  ipcMain: { on: mocks.listen },
  webContents: { fromId: (id: number) => mocks.targets.get(id), getAllWebContents: () => [] }
}))
vi.mock('@main/bridge/nativeCapture', () => ({
  NativeCapture: class {
    start = vi.fn().mockResolvedValue(undefined)
    discardPending = vi.fn()
    dispose = vi.fn()
    constructor(_target: unknown, options: typeof mocks.captures[number]['options']) {
      mocks.captures.push({ options, start: this.start, dispose: this.dispose })
    }
  }
}))
import { OverlayManager } from '@main/bridge/overlayManager'

let target: WebContents
beforeEach(() => {
  mocks.targets.clear()
  mocks.captures.length = 0
  target = Object.assign(new EventEmitter(), {
    id: 7, isDestroyed: () => false, getType: () => 'webview',
    send: vi.fn(), executeJavaScript: vi.fn()
  }) as unknown as WebContents
  mocks.targets.set(7, target)
})

describe('原生网络采集接入', () => {
  it('同会话重复配置复用采集器，不执行网页脚本', () => {
    const manager = new OverlayManager()
    manager.bindSession('sess_a', 7)
    manager.configureNativeCapture('sess_a', 'deepseek')
    manager.configureNativeCapture('sess_a', 'deepseek')
    expect(mocks.captures).toHaveLength(1)
    expect(mocks.captures[0]!.start).toHaveBeenCalledTimes(1)
    expect(target.executeJavaScript).not.toHaveBeenCalled()
  })

  it('主进程网络流推给当前对话，网页只接收无正文健康信号', () => {
    const manager = new OverlayManager()
    const onStream = vi.fn()
    manager.onPageStream = onStream
    manager.bindSession('sess_a', 7)
    manager.configureNativeCapture('sess_a', 'deepseek')
    const capture = mocks.captures[0]!
    capture.options.state('active', true)
    capture.options.emit({ type: 'net-stream', text: '原生正文', think: '', finished: false })
    expect(onStream).toHaveBeenCalledWith('sess_a', '原生正文', expect.any(Number))
    expect(target.send).toHaveBeenCalledWith('lidow:overlay-cmd', {
      kind: 'capture-state', sessionId: 'sess_a', captureState: 'active', progressed: true
    })
  })

  it('长回复不重复发送未变的思考，等长更正和新一轮的同文思考仍要上报', () => {
    const manager = new OverlayManager()
    const onStream = vi.fn()
    const onThink = vi.fn()
    manager.onPageStream = onStream
    manager.setThinkChunkHandler(onThink)
    manager.bindSession('sess_a', 7)
    manager.configureNativeCapture('sess_a', 'deepseek')
    const capture = mocks.captures[0]!.options
    const think = '分析'.repeat(5000)
    capture.state('active', false)
    for (let i = 1; i <= 288; i++) {
      capture.emit({ type: 'net-stream', text: '答'.repeat(i), think, finished: false })
    }
    expect(onStream).toHaveBeenCalledTimes(288)
    expect(onThink.mock.calls.length).toBe(1)
    const edited = '修正' + think.slice(2)
    capture.emit({ type: 'net-stream', text: '完成', think: edited, finished: true })
    expect(onThink).toHaveBeenLastCalledWith('sess_a', edited)
    capture.state('idle')
    capture.state('active', false)
    capture.emit({ type: 'net-stream', text: '', think: edited, finished: false })
    expect(onThink.mock.calls.length).toBe(3)
  })

  it('换绑后销毁旧采集器，迟到事件不能落入新会话', () => {
    const manager = new OverlayManager()
    const onStream = vi.fn()
    manager.onPageStream = onStream
    manager.bindSession('sess_a', 7)
    manager.configureNativeCapture('sess_a', 'deepseek')
    const old = mocks.captures[0]!
    manager.bindSession('sess_b', 7)
    expect(old.dispose).toHaveBeenCalledTimes(1)
    manager.configureNativeCapture('sess_b', 'claude')
    old.options.emit({ type: 'net-stream', text: '旧会话', finished: false })
    expect(onStream).not.toHaveBeenCalled()
    mocks.captures[1]!.options.emit({ type: 'net-stream', text: '新会话', finished: false })
    expect(onStream).toHaveBeenCalledWith('sess_b', '新会话', expect.any(Number))
  })

  it('主框架导航使旧采集失效，页面就绪后重新绑定原生采集', () => {
    const manager = new OverlayManager()
    const onStream = vi.fn()
    manager.onPageStream = onStream
    manager.bindSession('sess_a', 7)
    manager.configureNativeCapture('sess_a', 'deepseek')
    const old = mocks.captures[0]!
    target.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(old.dispose).toHaveBeenCalledTimes(1)
    old.options.emit({ type: 'net-stream', text: '导航前的回复', finished: false })
    expect(onStream).not.toHaveBeenCalled()
    target.emit('dom-ready')
    expect(mocks.captures).toHaveLength(2)
    target.emit('did-finish-load')
    expect(mocks.captures).toHaveLength(2)
    manager.disposeWebContents(7)
    expect(target.listenerCount('dom-ready')).toBe(0)
  })

  it('同文的下一轮网页直发回复不能被上一轮去重吞掉', () => {
    const manager = new OverlayManager()
    const onReply = vi.fn()
    manager.setPageReplyHandler(onReply)
    manager.bindSession('sess_a', 7)
    manager.configureNativeCapture('sess_a', 'deepseek')
    const capture = mocks.captures[0]!
    capture.options.state('active', false)
    capture.options.emit({ type: 'net-response', text: '相同回复', status: 'finished' })
    capture.options.state('idle')
    capture.options.state('active', false)
    capture.options.emit({ type: 'net-response', text: '相同回复', status: 'finished' })
    expect(onReply).toHaveBeenCalledTimes(2)
  })

  it('原生采集不可用只提示一次，并把兼容状态发给当前网页', () => {
    const manager = new OverlayManager()
    manager.onCaptureFallback = vi.fn()
    manager.bindSession('sess_a', 7)
    manager.configureNativeCapture('sess_a', 'deepseek')
    mocks.captures[0]!.options.state('unavailable')
    mocks.captures[0]!.options.state('unavailable')
    expect(manager.onCaptureFallback).toHaveBeenCalledTimes(1)
    expect(target.send).toHaveBeenCalledWith('lidow:overlay-cmd', {
      kind: 'capture-state', sessionId: 'sess_a', captureState: 'unavailable', progressed: false
    })
  })

  it('原生收尾后迟到的 DOM 片段不能重新显示生成状态或再接管回复', () => {
    const manager = new OverlayManager()
    const onStream = vi.fn()
    const onReply = vi.fn()
    manager.onPageStream = onStream
    manager.setPageReplyHandler(onReply)
    manager.bindSession('sess_a', 7)
    manager.configureNativeCapture('sess_a', 'deepseek')
    const capture = mocks.captures[0]!.options
    capture.state('active', true)
    capture.emit({ type: 'net-response', text: '完成了', status: 'finished' })
    capture.state('idle')
    const dispatch = mocks.listen.mock.calls.at(-1)![1]
    dispatch({ sender: target }, { type: 'stream-start' })
    dispatch({ sender: target }, { type: 'stream-chunk', text: '完成了 复制' })
    dispatch({ sender: target }, { type: 'stream-end', text: '完成了 复制' })
    expect(onStream).not.toHaveBeenCalled()
    expect(onReply).toHaveBeenCalledTimes(1)
    dispatch({ sender: target }, { type: 'user-message', text: '再问' })
    dispatch({ sender: target }, { type: 'stream-start' })
    dispatch({ sender: target }, { type: 'stream-end', text: '下一轮' })
    expect(onReply).toHaveBeenLastCalledWith('sess_a', '下一轮')
  })

  it('解绑与销毁释放原生采集器', () => {
    const manager = new OverlayManager()
    manager.bindSession('sess_a', 7)
    manager.configureNativeCapture('sess_a', 'deepseek')
    manager.unbindSession('sess_a')
    expect(mocks.captures[0]!.dispose).toHaveBeenCalledTimes(1)
    manager.bindSession('sess_b', 7)
    manager.configureNativeCapture('sess_b', 'claude')
    manager.disposeWebContents(7)
    expect(mocks.captures[1]!.dispose).toHaveBeenCalledTimes(1)
  })
})

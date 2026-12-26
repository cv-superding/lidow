import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OverlayEvent } from '@shared/types'
import { NativeCapture } from '@main/bridge/nativeCapture'

const url = 'https://chat.deepseek.com/api/v0/chat/completion'
const sse = (text: string): string => `data: ${JSON.stringify({ v: text })}\n\n`
const b64 = (data: string | Buffer): string => Buffer.from(data).toString('base64')
const done = 'data: [DONE]\n\n'
const settle = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve() }
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

class FakeDebugger extends EventEmitter {
  results = new Map<string, unknown>()
  sendCommand = vi.fn(async (method: string, params?: { requestId?: string }) => {
    if (method === 'Network.streamResourceContent') return this.results.get(params!.requestId!) ?? { bufferedData: '' }
    return {}
  })
  message(method: string, params: unknown): void { this.emit('message', {}, `Network.${method}`, params) }
  request(id: string, targetUrl = url, method = 'POST'): void {
    this.message('requestWillBeSent', { requestId: id, request: {
      url: targetUrl, method,
      get headers(): never { throw new Error('must not read request headers') },
      get postData(): never { throw new Error('must not read request body') }
    } })
  }
  response(id: string, mimeType = 'text/event-stream', status = 200): void {
    this.message('responseReceived', { requestId: id, response: { url, mimeType, status } })
  }
  data(id: string, data: string | Buffer): void {
    this.message('dataReceived', { requestId: id, data: b64(data), dataLength: Buffer.byteLength(data) })
  }
}

function harness(sessionId = 'session-a', cdp = new FakeDebugger()) {
  const target = Object.assign(new EventEmitter(), { debugger: cdp, isDestroyed: () => false })
  const events: OverlayEvent[] = []
  const bindings: string[] = []
  const state = vi.fn()
  const warning = vi.fn()
  const release = vi.fn()
  const debuggerLease = vi.fn(() => ({ release }))
  const options = {
    providerId: 'deepseek', sessionId,
    emit: (event: OverlayEvent) => { bindings.push(sessionId); events.push(event) },
    state, warning, debuggerLease
  }
  const capture = new NativeCapture(target as unknown as WebContents, options)
  return { cdp, target, options, events, bindings, state, warning, release, debuggerLease, capture }
}

const captures: ReturnType<typeof harness>[] = []
function setup(sessionId?: string, cdp?: FakeDebugger) {
  const h = harness(sessionId, cdp)
  captures.push(h)
  return h
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => { for (const h of captures.splice(0)) h.capture.dispose(); vi.useRealTimers() })

describe('NativeCapture with CDP byte streaming', () => {
  it('enables Network once and never injects page code or polls response bodies', async () => {
    const h = setup()
    await Promise.all([h.capture.start(), h.capture.start()])
    expect(h.debuggerLease).toHaveBeenCalledTimes(1)
    expect(h.cdp.sendCommand.mock.calls.filter(([method]) => method === 'Network.enable')).toHaveLength(1)
    h.cdp.request('a'); h.cdp.response('a'); await settle()
    h.cdp.data('a', sse('ok') + done)
    expect(h.cdp.sendCommand.mock.calls.map(([method]) => method)).toEqual(['Network.enable', 'Network.streamResourceContent'])
    expect(h.events.filter(e => e.type === 'net-response')).toHaveLength(1)
  })

  it('binds callbacks before response and streams buffered bytes before queued live bytes', async () => {
    const h = setup()
    await h.capture.start()
    const pending = deferred<{ bufferedData: string }>()
    h.cdp.results.set('a', pending.promise)
    h.cdp.request('a')
    expect(h.state).toHaveBeenLastCalledWith('active', false)
    h.options.sessionId = 'session-rebound'
    const wrongEmit = vi.fn()
    const wrongState = vi.fn()
    h.options.emit = wrongEmit
    h.options.state = wrongState
    h.cdp.response('a')
    const bytes = Buffer.from(sse('中🙂'))
    const split = bytes.indexOf(Buffer.from('中')) + 1
    h.cdp.data('a', bytes.subarray(split))
    expect(h.events).toEqual([])
    pending.resolve({ bufferedData: b64(bytes.subarray(0, split)) })
    await settle(); await vi.advanceTimersByTimeAsync(130)
    expect(h.events).toContainEqual({ type: 'net-stream', text: '中🙂', think: '', finished: false })
    expect(h.events.some(e => e.type === 'net-response')).toBe(false)
    h.cdp.data('a', done)
    expect(h.events.filter(e => e.type === 'net-response')).toEqual([
      { type: 'net-response', text: '中🙂', status: 'finished' }
    ])
    expect(new Set(h.bindings)).toEqual(new Set(['session-a']))
    expect(wrongEmit).not.toHaveBeenCalled()
    expect(wrongState).not.toHaveBeenCalled()
    expect(h.state).toHaveBeenLastCalledWith('idle', false)
  })

  it('flushes first progress immediately, then coalesces stream and health IPC to the same 125ms window', async () => {
    const h = setup()
    await h.capture.start()
    h.cdp.request('a'); h.cdp.response('a'); await settle()
    const progress = () => h.state.mock.calls.filter(([, progressed]) => progressed)
    h.cdp.data('a', sse('a'))
    expect(progress()).toHaveLength(1)
    expect(h.events.filter(e => e.type === 'net-stream')).toEqual([
      { type: 'net-stream', text: 'a', think: '', finished: false }
    ])
    await vi.advanceTimersByTimeAsync(40)
    for (let i = 0; i < 10; i++) h.cdp.data('a', sse('b'))
    await vi.advanceTimersByTimeAsync(40)
    h.cdp.data('a', sse('c'))
    expect(progress()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(45)
    expect(progress()).toHaveLength(2)
    expect(h.events.filter(e => e.type === 'net-stream')).toEqual([
      { type: 'net-stream', text: 'a', think: '', finished: false },
      { type: 'net-stream', text: 'abbbbbbbbbbc', think: '', finished: false }
    ])
    h.cdp.data('a', sse('d') + done)
    h.cdp.message('loadingFinished', { requestId: 'a' })
    h.cdp.data('a', sse('late') + done)
    await vi.advanceTimersByTimeAsync(500)
    expect(progress()).toHaveLength(2)
    expect(h.events.filter(e => e.type === 'net-stream')).toHaveLength(3)
    expect(h.events.filter(e => e.type === 'net-stream').at(-1)).toMatchObject({ text: 'abbbbbbbbbbcd', finished: true })
    expect(h.events.filter(e => e.type === 'net-response')).toHaveLength(1)
    expect(h.state).toHaveBeenLastCalledWith('idle', false)
  })

  it('coalesces real progress across concurrent requests and does not emit idle-window heartbeats', async () => {
    const h = setup()
    await h.capture.start()
    h.cdp.request('a'); h.cdp.request('b'); h.cdp.response('a'); h.cdp.response('b'); await settle()
    h.cdp.data('a', sse('A'))
    h.cdp.data('b', sse('B'))
    h.cdp.data('a', sse('!'))
    expect(h.state.mock.calls.filter(([, progressed]) => progressed)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(125)
    expect(h.state.mock.calls.filter(([, progressed]) => progressed)).toHaveLength(2)
    expect(h.events.filter(e => e.type === 'net-stream').map(e => e.text)).toEqual(['A', 'A!', 'B'])
    const eventCount = h.events.length
    await vi.advanceTimersByTimeAsync(500)
    expect(h.state.mock.calls.filter(([, progressed]) => progressed)).toHaveLength(2)
    expect(h.events).toHaveLength(eventCount)
  })

  it.each([429, 503, 204])('reports HTTP %s before filtering a non-SSE error body', async (status) => {
    const h = setup()
    await h.capture.start()
    h.cdp.request('a'); h.cdp.response('a', 'application/json', status)
    h.cdp.message('loadingFinished', { requestId: 'a' })
    expect(h.events).toEqual([{ type: 'net-error', text: '', reason: `http_${status}` }])
    expect(h.cdp.sendCommand.mock.calls.map(([method]) => method)).toEqual(['Network.enable'])
    expect(h.state).toHaveBeenLastCalledWith('idle', false)
  })

  it('keeps collecting after a thinking-only finished frame until loadingFinished', async () => {
    const h = setup()
    await h.capture.start()
    h.cdp.request('a'); h.cdp.response('a'); await settle()
    h.cdp.data('a', 'data: {"v":{"response":{"fragments":[{"type":"THINK","content":"思考"}]}}}\n\n' +
      'data: {"p":"response/status","v":"FINISHED"}\n\n')
    expect(h.events.filter(e => e.type === 'net-error' || e.type === 'net-response')).toEqual([])
    h.cdp.data('a', 'data: {"p":"response/fragments","o":"APPEND","v":[{"type":"RESPONSE","content":"答案"}]}\n\n')
    h.cdp.message('loadingFinished', { requestId: 'a' })
    expect(h.events.filter(e => e.type === 'net-response')).toEqual([
      { type: 'net-response', text: '答案', status: 'finished' }
    ])
    expect(h.events.filter(e => e.type === 'net-error')).toEqual([])
  })

  it('times out a queued Network.enable, settles start and releases its lease without late revival', async () => {
    const h = setup()
    const pending = deferred<object>()
    h.cdp.sendCommand.mockImplementationOnce(() => pending.promise)
    let settledStart = false
    const starting = h.capture.start().then(() => { settledStart = true })
    await vi.advanceTimersByTimeAsync(5001)
    expect(h.state).toHaveBeenLastCalledWith('unavailable', false)
    expect(settledStart).toBe(true)
    await starting
    expect(h.warning.mock.calls[0]?.[0]).toMatch(/Network.enable.*timed out/)
    expect(h.release).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    pending.resolve({})
    await settle()
    h.cdp.request('late'); h.cdp.response('late'); h.cdp.data('late', sse('late') + done)
    expect(h.events).toEqual([])
    expect(h.state).toHaveBeenCalledTimes(1)
    expect(h.cdp.listenerCount('message')).toBe(0)
  })

  it('times out a queued streamResourceContent and rejects late bytes after unavailable', async () => {
    const h = setup()
    await h.capture.start()
    const pending = deferred<{ bufferedData: string }>()
    h.cdp.results.set('a', pending.promise)
    h.cdp.request('a'); h.cdp.response('a')
    h.cdp.data('a', sse('queued'))
    await vi.advanceTimersByTimeAsync(5001)
    expect(h.state).toHaveBeenLastCalledWith('unavailable', false)
    expect(h.warning.mock.calls[0]?.[0]).toMatch(/streamResourceContent.*timed out/)
    expect(h.release).toHaveBeenCalledTimes(1)
    expect(h.events).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
    const eventCount = h.events.length
    pending.resolve({ bufferedData: b64(sse('late') + done) })
    await settle()
    h.cdp.data('a', done)
    expect(h.events).toHaveLength(eventCount)
    expect(h.events.filter(e => e.type === 'net-response')).toEqual([])
  })

  it.each(['enable', 'stream'] as const)('dispose cancels the pending %s command timer and settles without callbacks', async (phase) => {
    const h = setup()
    const pending = deferred<{ bufferedData: string }>()
    if (phase === 'enable') h.cdp.sendCommand.mockImplementationOnce(() => pending.promise)
    const starting = h.capture.start()
    if (phase === 'stream') {
      await starting
      h.cdp.results.set('a', pending.promise)
      h.cdp.request('a'); h.cdp.response('a')
    }
    await settle()
    const stateCount = h.state.mock.calls.length
    h.capture.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await settle()
    let settledStart = false
    void starting.then(() => { settledStart = true })
    await settle()
    expect(settledStart).toBe(true)
    await starting
    pending.reject(new Error('late command rejection'))
    await settle(); await vi.advanceTimersByTimeAsync(6000)
    expect(h.events).toEqual([])
    expect(h.state.mock.calls).toHaveLength(stateCount)
    expect(h.warning).not.toHaveBeenCalled()
    expect(h.release).toHaveBeenCalledTimes(1)
  })

  it('does not report progress for metadata, heartbeat, duplicate snapshots or empty thinking', async () => {
    const h = setup()
    h.options.providerId = 'claude' // Constructor has already captured deepseek.
    await h.capture.start()
    h.cdp.request('a'); h.cdp.response('a'); await settle()
    h.cdp.data('a', ': ping\n\n' + 'data: {"p":"accumulated_token_usage","v":20}\n\n' +
      'data: {"v":{"response":{"fragments":[{"type":"THINK","content":""}]}}}\n\n')
    await vi.advanceTimersByTimeAsync(300)
    expect(h.state.mock.calls.filter(([, progressed]) => progressed)).toHaveLength(0)
    expect(h.events).toEqual([])
    h.cdp.data('a', 'data: {"v":"思考"}\n\n')
    h.cdp.data('a', 'data: {"v":{"response":{"fragments":[{"type":"THINK","content":"思考"}]}}}\n\n')
    expect(h.state.mock.calls.filter(([, progressed]) => progressed)).toHaveLength(1)
    expect(h.state).toHaveBeenLastCalledWith('active', true)
    expect(h.events.filter(e => e.type === 'net-response')).toHaveLength(0)
  })

  it('only captures the configured provider origin and completion path, never query strings or unrelated frames', async () => {
    const h = setup()
    await h.capture.start()
    for (const [id, address] of [
      ['other', 'https://example.org/api/v0/chat/completion'],
      ['query', 'https://chat.deepseek.com/assets?next=/api/v0/chat/completion'],
      ['suffix', `${url}_preview`],
      ['plain', url.replace('https:', 'http:')]
    ] as const) {
      h.cdp.request(id, address)
      h.cdp.response(id)
    }
    h.cdp.message('requestWillBeSent', { requestId: 'foreign-frame', request: { url, method: 'POST' }, documentURL: 'https://example.org/' })
    h.cdp.response('foreign-frame')
    await settle()
    expect(h.state).not.toHaveBeenCalled()
    expect(h.cdp.sendCommand).toHaveBeenCalledTimes(1)
  })

  it('observer command failure leaves the original request running for DOM fallback', async () => {
    const h = setup()
    await h.capture.start()
    h.cdp.results.set('lost', Promise.reject(new Error('No resource with given identifier found')))
    h.cdp.request('lost'); h.cdp.response('lost'); await settle()
    expect(h.events).toEqual([])
    expect(h.state).toHaveBeenLastCalledWith('unavailable', false)
  })

  it('ignores non-target requests, unsolicited responses and non-SSE responses', async () => {
    const h = setup()
    await h.capture.start()
    h.cdp.request('asset', 'https://chat.deepseek.com/assets/app.js', 'GET')
    h.cdp.response('asset'); h.cdp.data('asset', sse('not captured'))
    h.cdp.response('unsolicited')
    h.cdp.request('json'); h.cdp.response('json', 'application/json')
    h.cdp.data('json', sse('not SSE'))
    h.cdp.message('loadingFinished', { requestId: 'json' })
    expect(h.cdp.sendCommand.mock.calls.map(([method]) => method)).toEqual(['Network.enable'])
    expect(h.events).toEqual([])
    expect(h.state).toHaveBeenLastCalledWith('idle', false)
  })

  it('isolates concurrent request decoders and waits for the last one before idle', async () => {
    const h = setup()
    await h.capture.start()
    h.cdp.request('a'); h.cdp.request('b'); h.cdp.response('a'); h.cdp.response('b'); await settle()
    h.cdp.data('a', 'data: {"v":{"response":{"fragments":[{"type":"THINK","content":"想"}]}}}\n\n')
    h.cdp.data('b', sse('B') + done)
    expect(h.state.mock.calls.filter(([value]) => value === 'idle')).toHaveLength(0)
    h.cdp.data('a', 'data: {"p":"response/fragments","o":"APPEND","v":[{"type":"RESPONSE","content":"A"}]}\n\n' + done)
    expect(h.events.filter(e => e.type === 'net-response').map(e => e.text)).toEqual(['B', 'A'])
    expect(h.state).toHaveBeenLastCalledWith('idle', false)
  })

  it('marks stop requests without creating a completion and handles canceled loading exactly once', async () => {
    const h = setup()
    await h.capture.start()
    h.cdp.request('stop-only', 'https://chat.deepseek.com/api/v0/chat/stop_stream')
    expect(h.state).not.toHaveBeenCalled()
    h.cdp.request('a'); h.cdp.response('a'); await settle()
    h.cdp.data('a', sse('partial'))
    h.cdp.request('stop', 'https://chat.deepseek.com/api/v0/chat/stop_stream')
    h.cdp.message('loadingFailed', { requestId: 'a', canceled: true, errorText: 'net::ERR_ABORTED' })
    h.cdp.message('loadingFinished', { requestId: 'a' })
    expect(h.events.filter(e => e.type === 'net-response')).toEqual([
      { type: 'net-response', text: 'partial', status: 'stopped' }
    ])
    expect(h.events.filter(e => e.type === 'net-error')).toHaveLength(0)
  })

  it('settles an explicit stop before EOF and drops unflushed and later output', async () => {
    const h = setup()
    await h.capture.start()
    h.cdp.request('a'); h.cdp.response('a'); await settle()
    h.cdp.data('a', sse('partial'))
    h.cdp.data('a', sse(' queued'))
    h.events.length = 0
    h.cdp.request('stop', 'https://chat.deepseek.com/api/v0/chat/stop_stream')
    expect(h.events).toEqual([{ type: 'net-response', text: 'partial queued', status: 'stopped' }])
    expect(h.state).toHaveBeenLastCalledWith('idle', false)
    await vi.advanceTimersByTimeAsync(150)
    h.cdp.data('a', sse('late') + done)
    h.cdp.message('loadingFinished', { requestId: 'a' })
    expect(h.events).toHaveLength(1)
  })

  it('does not replay a stream snapshot on transport cancellation', async () => {
    const h = setup()
    await h.capture.start()
    h.cdp.request('a'); h.cdp.response('a'); await settle()
    h.cdp.data('a', sse('partial'))
    h.events.length = 0
    h.cdp.message('loadingFailed', { requestId: 'a', canceled: true })
    expect(h.events).toEqual([{ type: 'net-response', text: 'partial', status: 'stopped' }])
  })

  it('keeps an empty stopped stream stopped even when DONE arrives instead of loadingFailed', async () => {
    const h = setup()
    await h.capture.start()
    h.cdp.request('a'); h.cdp.response('a'); await settle()
    h.cdp.request('stop', 'https://chat.deepseek.com/api/v0/chat/stop_stream')
    h.cdp.data('a', done)
    expect(h.events).toEqual([{ type: 'net-response', text: '', status: 'stopped' }])
  })

  it('finishes a transport tail after an in-flight stream command, without duplicate body fallback', async () => {
    const h = setup()
    await h.capture.start()
    const pending = deferred<{ bufferedData: string }>()
    h.cdp.results.set('a', pending.promise)
    h.cdp.request('a'); h.cdp.response('a')
    h.cdp.message('loadingFinished', { requestId: 'a' })
    expect(h.events).toEqual([])
    pending.resolve({ bufferedData: b64('data: {"v":"tail"}') })
    await settle()
    expect(h.events.filter(e => e.type === 'net-response')).toHaveLength(1)
    expect(h.events.find(e => e.type === 'net-response')).toMatchObject({ text: 'tail' })
    expect(h.cdp.sendCommand.mock.calls.some(([method]) => method === 'Network.getResponseBody')).toBe(false)
  })

  it('reports network errors once with partial text and cancels pending stream flushes', async () => {
    const h = setup()
    await h.capture.start()
    h.cdp.request('a'); h.cdp.response('a'); await settle()
    h.cdp.data('a', sse('partial'))
    h.cdp.message('loadingFailed', { requestId: 'a', errorText: 'net::ERR_CONNECTION_RESET' })
    h.cdp.message('loadingFailed', { requestId: 'a', errorText: 'duplicate' })
    await vi.advanceTimersByTimeAsync(500)
    expect(h.events.filter(e => e.type === 'net-error')).toEqual([
      { type: 'net-error', text: 'partial', reason: 'net::ERR_CONNECTION_RESET' }
    ])
    expect(h.events.filter(e => e.type === 'net-response')).toHaveLength(0)
    expect(h.state).toHaveBeenLastCalledWith('idle', false)
  })

  it('signals unavailable with a warning for unsupported native streaming, without JS fallback', async () => {
    const h = setup()
    await h.capture.start()
    h.cdp.results.set('a', Promise.reject(new Error("'Network.streamResourceContent' wasn't found")))
    h.cdp.request('a'); h.cdp.response('a'); await settle()
    expect(h.state).toHaveBeenLastCalledWith('unavailable', false)
    expect(h.warning).toHaveBeenCalledTimes(1)
    expect(h.warning.mock.calls[0]?.[0]).toMatch(/streamResourceContent/)
    expect(h.events).toEqual([])
    expect(h.cdp.sendCommand.mock.calls.map(([method]) => method)).toEqual(['Network.enable', 'Network.streamResourceContent'])
  })

  it('does not leak old buffered results or timers after dispose and rebinding a WebContents', async () => {
    const old = setup('old')
    await old.capture.start()
    const pending = deferred<{ bufferedData: string }>()
    old.cdp.results.set('a', pending.promise)
    old.cdp.request('a'); old.cdp.response('a')
    old.capture.dispose(); old.capture.dispose()
    expect(old.release).toHaveBeenCalledTimes(1)
    expect(old.cdp.listenerCount('message')).toBe(0)
    const current = setup('new', old.cdp)
    await current.capture.start()
    old.cdp.results.delete('a')
    old.cdp.request('a'); old.cdp.response('a'); await settle()
    old.cdp.data('a', sse('new answer') + done)
    pending.resolve({ bufferedData: b64(sse('old secret') + done) })
    await settle(); await vi.advanceTimersByTimeAsync(500)
    expect(old.events).toEqual([])
    expect(current.events.filter(e => e.type === 'net-response')).toEqual([
      { type: 'net-response', text: 'new answer', status: 'finished' }
    ])
    expect(new Set(current.bindings)).toEqual(new Set(['new']))
  })

  it('silences active trailing updates and late command rejection when disposed', async () => {
    const h = setup()
    await h.capture.start()
    h.cdp.request('a'); h.cdp.response('a'); await settle()
    h.cdp.data('a', sse('unflushed'))
    const pending = deferred<{ bufferedData: string }>()
    h.cdp.results.set('b', pending.promise)
    h.cdp.request('b'); h.cdp.response('b')
    const statesBefore = h.state.mock.calls.length
    const eventsBefore = h.events.length
    h.capture.dispose()
    pending.reject(new Error('late'))
    h.cdp.data('a', done)
    await settle(); await vi.advanceTimersByTimeAsync(500)
    expect(h.events).toHaveLength(eventsBefore)
    expect(h.state.mock.calls).toHaveLength(statesBefore)
    expect(h.warning).not.toHaveBeenCalled()
  })

  it('caps queued data while streamResourceContent is pending', async () => {
    const h = setup()
    await h.capture.start()
    const pending = deferred<{ bufferedData: string }>()
    h.cdp.results.set('a', pending.promise)
    h.cdp.request('a'); h.cdp.response('a')
    h.cdp.data('a', Buffer.alloc(8 * 1024 * 1024 + 1, 120))
    pending.resolve({ bufferedData: '' })
    await settle()
    expect(h.events.filter(e => e.type === 'net-error')).toHaveLength(1)
    expect(h.events.find(e => e.type === 'net-error')).toMatchObject({ reason: 'native_stream_limit' })
  })

  it('terminates requests on debugger detach and never resumes them as live capture', async () => {
    const h = setup()
    await h.capture.start()
    h.cdp.request('a'); h.cdp.response('a'); await settle()
    h.cdp.emit('detach', {}, 'target_closed')
    h.cdp.data('a', sse('late') + done)
    expect(h.state).toHaveBeenLastCalledWith('unavailable', false)
    expect(h.events).toEqual([])
    expect(h.warning).toHaveBeenCalledTimes(1)
  })
})

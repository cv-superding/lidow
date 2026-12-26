import type { Debugger, WebContents } from 'electron'
import type { OverlayEvent } from '@shared/types'
import { HOOKS, type ProviderHookSpec } from '../providers/hooks'
import { MAX_NATIVE_STREAM_BYTES, NativeStream, type NativeStreamSnapshot } from '../providers/nativeStream'
import { acquireDebugger } from './debuggerLease'

type Lease = { release(): void }

export interface NativeCaptureOptions {
  providerId: string
  sessionId: string
  emit: (event: OverlayEvent) => void
  state: (state: 'active' | 'idle' | 'unavailable', progressed?: boolean) => void
  /** Optional parent-facing diagnostic; unavailable is always also reported through state. */
  warning?: (message: string) => void
  debuggerLease?: ((debuggerInstance: Debugger) => Lease) | Lease
}

interface RequestCapture {
  id: string
  sessionId: string
  stream: NativeStream
  responseStarted: boolean
  ready: boolean
  ended: boolean
  stopped: boolean
  dirty: boolean
  bytes: number
  queued: Buffer[]
  cancelCommand?: () => void
}

interface NetworkMessage {
  requestId?: string
  documentURL?: string
  request?: { url?: string; method?: string }
  response?: { mimeType?: string; status?: number; headers?: Record<string, unknown> }
  data?: string
  errorText?: string
  canceled?: boolean
}

const FLUSH_MS = 125
const COMMAND_TIMEOUT_MS = 5000
const MAX_REQUESTS = 16
class NativeCommandTimeout extends Error {}

/** Observes only provider completion SSEs through CDP; never modifies the page's networking. */
export class NativeCapture {
  private readonly spec?: ProviderHookSpec
  private readonly sessionId: string
  private readonly emitEvent: NativeCaptureOptions['emit']
  private readonly reportState: NativeCaptureOptions['state']
  private readonly warning: (message: string) => void
  private readonly leaseSource?: NativeCaptureOptions['debuggerLease']
  private readonly requests = new Map<string, RequestCapture>()
  private readonly pendingCommands = new Set<() => void>()
  private progressTimer?: ReturnType<typeof setTimeout>
  private lease?: Lease
  private starting?: Promise<void>
  private disposed = false
  private unavailable = false

  constructor(private readonly target: WebContents, options: NativeCaptureOptions) {
    // Copy the binding, including callbacks. Mutating an options object cannot rebind in-flight work.
    this.spec = Object.hasOwn(HOOKS, options.providerId) ? HOOKS[options.providerId] : undefined
    this.sessionId = options.sessionId
    this.emitEvent = options.emit
    this.reportState = options.state
    this.warning = options.warning ?? ((message) => console.warn(message))
    this.leaseSource = options.debuggerLease
  }

  start(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    this.starting ??= this.initialize()
    return this.starting
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const request of this.requests.values()) this.clearRequest(request)
    this.requests.clear()
    this.cancelPending()
    this.removeListeners()
    this.releaseLease()
  }

  /** 仅放弃当前轮的读取，不中止网页请求，也不拆掉下一轮要复用的观察器。 */
  discardPending(): void {
    if (!this.requests.size) return
    for (const request of this.requests.values()) this.clearRequest(request)
    this.requests.clear()
    if (this.progressTimer) clearTimeout(this.progressTimer)
    this.progressTimer = undefined
    this.state('idle', false)
  }

  private async initialize(): Promise<void> {
    if (!this.spec || this.target.isDestroyed()) {
      this.setUnavailable(this.spec ? 'WebContents is destroyed' : 'Unsupported provider')
      return
    }
    try {
      this.lease = typeof this.leaseSource === 'function'
        ? this.leaseSource(this.target.debugger)
        : this.leaseSource ?? acquireDebugger(this.target.debugger)
      this.target.debugger.on('message', this.onMessage)
      this.target.debugger.on('detach', this.onDetach)
      this.target.once('destroyed', this.onDestroyed)
      await this.command('Network.enable', {
        maxTotalBufferSize: MAX_NATIVE_STREAM_BYTES * 2,
        maxResourceBufferSize: MAX_NATIVE_STREAM_BYTES
      })
    } catch (error) {
      if (!this.disposed) this.setUnavailable(`Network.enable: ${this.errorText(error)}`)
    }
  }

  /** A target without a renderer can queue CDP forever. Cancellation settles our wait,
   * clears its timer and observes any later rejection without reviving the capture. */
  private command<T = unknown>(method: string, params: Record<string, unknown>, request?: RequestCapture): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const finish = (callback: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.pendingCommands.delete(cancel)
        if (request?.cancelCommand === cancel) request.cancelCommand = undefined
        callback()
      }
      const cancel = (): void => finish(() => reject(new Error(`${method} canceled`)))
      const timer = setTimeout(() => {
        finish(() => reject(new NativeCommandTimeout(`${method} timed out after ${COMMAND_TIMEOUT_MS}ms`)))
      }, COMMAND_TIMEOUT_MS)
      this.pendingCommands.add(cancel)
      if (request) request.cancelCommand = cancel
      try {
        void this.target.debugger.sendCommand(method, params).then(
          (result: unknown) => finish(() => resolve(result as T)),
          (error: unknown) => finish(() => reject(error))
        )
      } catch (error) {
        finish(() => reject(error))
      }
    })
  }

  private readonly onDestroyed = (): void => { this.dispose() }
  private readonly onDetach = (_event: unknown, reason: string): void => {
    this.setUnavailable(`Debugger detached: ${reason}`)
  }

  private readonly onMessage = (
    _event: unknown, method: string, params: NetworkMessage, childSessionId?: string
  ): void => {
    if (this.disposed || this.unavailable || childSessionId || !params.requestId) return
    if (method === 'Network.requestWillBeSent') {
      this.onRequest(params.requestId, params.request, params.documentURL)
      return
    }
    const request = this.requests.get(params.requestId)
    if (!request) return
    if (method === 'Network.responseReceived') {
      this.onResponse(request, params.response)
    } else if (method === 'Network.dataReceived' && request.responseStarted && typeof params.data === 'string') {
      const bytes = this.decodeData(request, params.data)
      if (!bytes || !this.isLive(request)) return
      if (request.ready) request.stream.push(bytes)
      else request.queued.push(bytes)
    } else if (method === 'Network.loadingFinished') {
      request.ended = true
      if (request.ready) request.stream.finish(request.stopped)
      else if (!request.responseStarted) this.discard(request)
    } else if (method === 'Network.loadingFailed') {
      if (request.stopped || params.canceled) {
        request.stopped = true
        request.stream.finish(true)
      } else {
        request.stream.fail(params.errorText || 'native_network_error')
      }
    }
  }

  private onRequest(id: string, input: NetworkMessage['request'], documentURL?: string): void {
    // 重定向会复用 requestId，先释放旧归属，再判断新地址。
    const previous = this.requests.get(id)
    if (previous) this.discard(previous)
    if (!this.spec || !input?.url || input.method?.toUpperCase() !== 'POST') return
    // 只匹配平台自身的对话路径。不读取请求体、请求头或 Cookie。
    const url = URL.parse(input.url)
    if (!url || !this.spec.origins.includes(url.origin)) return
    if (documentURL && URL.parse(documentURL)?.origin !== url.origin) return
    if (this.spec.isStopStream?.(url.pathname, input.method)) {
      // 停止意图已明确，不能等到 EOF 才通知等待方；期间可能还会收到旧分片。
      for (const request of [...this.requests.values()]) {
        request.stopped = true
        request.stream.finish(true)
      }
      return
    }
    if (!this.spec.isCompletion(url.pathname, input.method)) return
    if (this.requests.size >= MAX_REQUESTS) {
      this.emit({ type: 'net-error', text: '', reason: 'native_capture_request_limit' })
      return
    }
    const request: RequestCapture = {
      id, sessionId: this.sessionId, responseStarted: false, ready: false, ended: false,
      stopped: false, dirty: false, bytes: 0, queued: [],
      stream: new NativeStream(this.spec, {
        onChange: () => this.changed(request),
        onFinish: (snapshot) => this.terminal(request, snapshot),
        onError: (reason, snapshot) => this.terminal(request, snapshot, reason)
      })
    }
    this.requests.set(id, request)
    this.state('active', false)
  }

  private onResponse(request: RequestCapture, response: NetworkMessage['response']): void {
    if (!response || request.responseStarted) return
    // Error bodies are commonly JSON/HTML; MIME filtering must not hide HTTP failures.
    if (typeof response.status === 'number' && response.status !== 200) {
      request.stream.fail(`http_${response.status}`)
      return
    }
    let mime = response.mimeType ?? ''
    if (!mime && response.headers) {
      const contentType = Object.entries(response.headers).find(([key]) => key.toLowerCase() === 'content-type')
      if (typeof contentType?.[1] === 'string') mime = contentType[1]
    }
    if (mime.split(';', 1)[0]?.trim().toLowerCase() !== 'text/event-stream') {
      this.discard(request)
      return
    }
    request.responseStarted = true
    void this.streamResponse(request)
  }

  private async streamResponse(request: RequestCapture): Promise<void> {
    try {
      const result = await this.command<{ bufferedData?: string }>(
        'Network.streamResourceContent', { requestId: request.id }, request
      )
      if (!this.isLive(request)) return
      if (typeof result?.bufferedData !== 'string') {
        this.setUnavailable('Network.streamResourceContent did not return bufferedData')
        return
      }
      // Live events may arrive before the command promise resolves. The command's buffered
      // prefix must be decoded first (even when a UTF-8 code point straddles the boundary).
      const buffered = this.decodeData(request, result.bufferedData)
      if (buffered && this.isLive(request)) request.stream.push(buffered)
      for (const bytes of request.queued) {
        if (!this.isLive(request)) break
        request.stream.push(bytes)
      }
      request.queued = []
      if (!this.isLive(request)) return
      request.ready = true
      if (request.ended) request.stream.finish(request.stopped)
    } catch (error) {
      if (!this.isLive(request)) return
      // 命令失败只说明观察器读不到流，并不代表网页请求失败。不要触发重发。
      this.setUnavailable(`Network.streamResourceContent: ${this.errorText(error)}`)
    }
  }

  private decodeData(request: RequestCapture, encoded: string): Buffer | undefined {
    // Check before allocating a potentially large base64-decoded buffer, including queued data.
    const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
    const size = Math.floor(encoded.length * 3 / 4) - padding
    if (request.bytes + size > MAX_NATIVE_STREAM_BYTES) {
      request.stream.fail('native_stream_limit')
      return undefined
    }
    const bytes = Buffer.from(encoded, 'base64')
    request.bytes += bytes.byteLength
    return bytes
  }

  private changed(request: RequestCapture): void {
    if (!this.isLive(request)) return
    request.dirty = true
    if (!this.progressTimer) this.flushProgress()
  }

  private flushProgress(): void {
    this.progressTimer = undefined
    if (this.disposed || this.unavailable) return
    const changed = [...this.requests.values()].filter(request => request.dirty)
    if (changed.length === 0) return
    for (const request of changed) request.dirty = false
    // One health signal for the whole capture, even with concurrent SSE requests.
    // The first is immediate; subsequent real changes share the stream flush cadence.
    this.progressTimer = setTimeout(() => this.flushProgress(), FLUSH_MS)
    this.state('active', true)
    for (const request of changed) {
      if (this.isLive(request)) this.emitStream(request.stream.snapshot, false)
    }
  }

  private emitStream(snapshot: NativeStreamSnapshot, finished: boolean): void {
    if (!snapshot.text && !snapshot.think) return
    this.emit({ type: 'net-stream', text: snapshot.text, think: snapshot.think, finished })
  }

  private terminal(request: RequestCapture, snapshot: NativeStreamSnapshot, reason?: string): void {
    if (!this.isLive(request)) return
    this.requests.delete(request.id)
    this.clearRequest(request)
    // 停止只发终态；重放最后一个快照会再次唤醒纯净模式。
    if (!request.stopped) this.emitStream(snapshot, !reason)
    if (reason) {
      this.emit({ type: 'net-error', text: snapshot.text, reason })
    } else {
      this.emit({
        type: 'net-response', text: snapshot.text, status: request.stopped ? 'stopped' : 'finished',
        ...(snapshot.accumulatedTokens === undefined ? {} : { tokens: snapshot.accumulatedTokens })
      })
    }
    if (!this.unavailable && this.requests.size === 0) this.state('idle', false)
  }

  private isLive(request: RequestCapture): boolean {
    return !this.disposed && this.requests.get(request.id) === request
  }

  private discard(request: RequestCapture): void {
    this.requests.delete(request.id)
    this.clearRequest(request)
    if (this.requests.size === 0) this.state('idle', false)
  }

  private clearRequest(request: RequestCapture): void {
    request.cancelCommand?.()
    request.dirty = false
    request.queued = []
    request.stream.dispose()
  }

  private cancelPending(): void {
    for (const cancel of [...this.pendingCommands]) cancel()
    if (this.progressTimer) clearTimeout(this.progressTimer)
    this.progressTimer = undefined
  }

  private setUnavailable(reason: string): void {
    if (this.disposed || this.unavailable) return
    this.unavailable = true
    // Losing the native observer is not a server/network failure. Leave the page's
    // generation and DOM-compatible completion path alone; do not trigger a retry.
    for (const request of this.requests.values()) this.clearRequest(request)
    this.requests.clear()
    this.cancelPending()
    this.removeListeners()
    this.releaseLease()
    if (!this.disposed) {
      this.warning(`Native capture unavailable: ${reason}. JavaScript hook fallback is disabled.`)
      this.state('unavailable', false)
    }
  }

  private removeListeners(): void {
    this.target.debugger.removeListener('message', this.onMessage)
    this.target.debugger.removeListener('detach', this.onDetach)
    this.target.removeListener('destroyed', this.onDestroyed)
  }

  private releaseLease(): void {
    const lease = this.lease
    this.lease = undefined
    lease?.release()
  }

  private emit(event: OverlayEvent): void { if (!this.disposed) this.emitEvent(event) }
  private state(state: 'active' | 'idle' | 'unavailable', progressed: boolean): void {
    if (!this.disposed) this.reportState(state, progressed)
  }
  private errorText(error: unknown): string { return error instanceof Error ? error.message : String(error) }
}

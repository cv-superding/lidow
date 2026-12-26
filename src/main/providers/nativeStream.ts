import type { ProviderHookSpec } from './hooks'

/** Bound raw input as well as retained response text, including an unterminated SSE line. */
export const MAX_NATIVE_STREAM_BYTES = 8 * 1024 * 1024

export interface NativeStreamSnapshot {
  text: string
  think: string
  accumulatedTokens?: number
  msgIds?: unknown
}

export interface NativeStreamOptions {
  onChange: (snapshot: NativeStreamSnapshot) => void
  onFinish: (snapshot: NativeStreamSnapshot) => void
  onError: (reason: string, snapshot: NativeStreamSnapshot) => void
  maxBytes?: number
}

/** Byte-oriented SSE reader. No page objects, JavaScript injection, or response cloning. */
export class NativeStream {
  private readonly decoder = new TextDecoder('utf-8')
  private readonly context: NonNullable<Parameters<ProviderHookSpec['extract']>[1]> = {
    fragmentTypes: [], currentIndex: -1, observed: false
  }
  private readonly limit: number
  private bytes = 0
  private text = ''
  private think = ''
  private accumulatedTokens?: number
  private msgIds?: unknown
  private line = ''
  private data: string[] = []
  private event = ''
  private skipLF = false
  private ended = false
  private incomplete = false

  constructor(private readonly spec: ProviderHookSpec, private readonly options: NativeStreamOptions) {
    this.limit = options.maxBytes ?? MAX_NATIVE_STREAM_BYTES
  }

  get snapshot(): NativeStreamSnapshot {
    return {
      text: this.text,
      think: this.think,
      ...(this.accumulatedTokens === undefined ? {} : { accumulatedTokens: this.accumulatedTokens }),
      ...(this.msgIds === undefined ? {} : { msgIds: this.msgIds })
    }
  }

  push(bytes: Uint8Array): void {
    if (this.ended || bytes.length === 0) return
    this.bytes += bytes.byteLength
    if (this.bytes > this.limit) {
      this.fail('native_stream_limit')
      return
    }
    this.consume(this.decoder.decode(bytes, { stream: true }))
  }

  /** EOF is authoritative even when the final SSE frame has no empty-line delimiter. */
  finish(stopped = false): void {
    if (this.ended) return
    if (!stopped) {
      this.consume(this.decoder.decode())
      if (this.ended) return
      if (this.line) {
        const line = this.line
        this.line = ''
        this.consumeLine(line)
      }
      this.consumeFrame()
      if (this.ended) return
    }
    this.complete(stopped)
  }

  fail(reason: string): void {
    if (this.ended) return
    this.ended = true
    this.clearFrame()
    this.options.onError(reason, this.snapshot)
  }

  dispose(): void {
    this.ended = true
    this.clearFrame()
  }

  private clearFrame(): void {
    this.line = ''
    this.data = []
    this.event = ''
  }

  private complete(stopped = false): void {
    if (this.ended) return
    if (!stopped && this.incomplete) {
      this.fail('incomplete')
      return
    }
    if (!stopped && !this.text.trim()) {
      this.fail('empty')
      return
    }
    this.ended = true
    this.clearFrame()
    this.options.onFinish(this.snapshot)
  }

  private consume(text: string): void {
    // Scan only new input; a very long unterminated data line is not rescanned per chunk.
    let start = 0
    for (let i = 0; i < text.length && !this.ended; i++) {
      const c = text.charCodeAt(i)
      if (this.skipLF) {
        this.skipLF = false
        if (c === 10) { start = i + 1; continue }
      }
      if (c !== 10 && c !== 13) continue
      const line = this.line + text.slice(start, i)
      this.line = ''
      start = i + 1
      this.skipLF = c === 13
      this.consumeLine(line)
    }
    if (!this.ended) this.line += text.slice(start)
  }

  private consumeLine(line: string): void {
    if (!line) { this.consumeFrame(); return }
    if (line.startsWith(':')) return
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    let value = colon < 0 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') this.data.push(value)
    else if (field === 'event') this.event = value
  }

  private consumeFrame(): void {
    if (this.ended) return
    const event = this.event
    const payload = this.data.join('\n')
    this.data = []
    this.event = ''
    if (!payload.trim()) return
    if (event === 'error') { this.fail('server_error'); return }
    if (payload.trim() === '[DONE]') { this.complete(); return }
    let parsed: unknown
    try { parsed = JSON.parse(payload) } catch {
      this.fail('native_stream_invalid_json')
      return
    }
    if (!parsed || typeof parsed !== 'object') return
    const frame = parsed as { error?: unknown; type?: unknown }
    if (frame.error || frame.type === 'error') {
      this.fail('server_error')
      return
    }
    try {
      const result = this.spec.extract(parsed, this.context)
      // The existing DeepSeek spec delegates these two token shapes to its transport,
      // rather than implementing captureMeta. Preserve that protocol here as well.
      const tokenFrame = parsed as {
        p?: string; v?: number | { response?: { accumulated_token_usage?: number } }
      }
      const transportTokens = tokenFrame.p === 'accumulated_token_usage' && typeof tokenFrame.v === 'number'
        ? tokenFrame.v
        : typeof tokenFrame.v === 'object' ? tokenFrame.v?.response?.accumulated_token_usage : undefined
      const meta = this.spec.captureMeta?.(parsed) ?? (
        transportTokens === undefined ? null : { accumulatedTokens: transportTokens }
      )
      if (typeof meta?.accumulatedTokens === 'number' && Number.isFinite(meta.accumulatedTokens)) {
        this.accumulatedTokens = meta.accumulatedTokens
      }
      if (meta?.msgIds !== undefined) this.msgIds = meta.msgIds
      if (!result) return
      const previousText = this.text
      const previousThink = this.think
      if (typeof result.text === 'string') {
        this.text = result.replace ? result.text : this.text + result.text
      }
      if (typeof result.think === 'string') this.think += result.think
      if (this.text !== previousText || this.think !== previousThink) this.options.onChange(this.snapshot)
      if (this.ended) return
      if (result.exhausted) { this.fail('context_exhausted'); return }
      if (result.incomplete) this.incomplete = true
      // Some providers finish a thinking segment before sending the answer. With no
      // response text, only DONE / transport EOF can authoritatively classify it empty.
      if (result.finished && this.text.trim()) this.complete()
    } catch {
      this.fail('native_stream_parse_error')
    }
  }
}

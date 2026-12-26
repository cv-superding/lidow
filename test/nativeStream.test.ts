import { describe, expect, it, vi } from 'vitest'
import { HOOKS } from '@main/providers/hooks'
import { NativeStream } from '@main/providers/nativeStream'

const frame = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`

function stream(provider = 'deepseek', maxBytes?: number) {
  const onChange = vi.fn()
  const onFinish = vi.fn()
  const onError = vi.fn()
  const decoder = new NativeStream(HOOKS[provider]!, { onChange, onFinish, onError, maxBytes })
  return { decoder, onChange, onFinish, onError }
}

describe('NativeStream (real provider specs, no injected page code)', () => {
  it('decodes one-byte UTF-8 chunks, CRLF, multiple data lines and an unterminated DONE frame', () => {
    const { decoder, onFinish, onError } = stream()
    const sse = '\uFEFF: heartbeat\r\nevent: message\r\ndata: {"v":\r\ndata: "中文🙂"}\r\n\r\n' +
      frame({ p: 'accumulated_token_usage', v: 73 }) + 'data: [DONE]'
    for (const byte of Buffer.from(sse)) decoder.push(Buffer.from([byte]))
    expect(onFinish).not.toHaveBeenCalled()
    decoder.finish()
    decoder.finish()
    expect(onError).not.toHaveBeenCalled()
    expect(onFinish).toHaveBeenCalledTimes(1)
    expect(onFinish.mock.calls[0]?.[0]).toMatchObject({ text: '中文🙂', think: '', accumulatedTokens: 73 })
  })

  it('does not treat empty or nonempty thinking as completion or as response text', () => {
    const { decoder, onChange, onFinish, onError } = stream()
    decoder.push(Buffer.from(frame({ v: { response: { fragments: [{ type: 'THINK', content: '' }] } } })))
    expect(onChange).not.toHaveBeenCalled()
    expect(onFinish).not.toHaveBeenCalled()
    decoder.push(Buffer.from(frame({ v: '先想' })))
    expect(onChange.mock.calls[0]?.[0]).toMatchObject({ text: '', think: '先想' })
    expect(onFinish).not.toHaveBeenCalled()
    decoder.push(Buffer.from('data: [DONE]\n\n'))
    expect(onFinish).not.toHaveBeenCalled()
    expect(onError.mock.calls[0]?.[0]).toBe('empty')
  })

  it.each(['done', 'eof'] as const)('does not let a thinking-only finished hint swallow later text before %s', (ending) => {
    const { decoder, onFinish, onError } = stream()
    decoder.push(Buffer.from(frame({ v: { response: { fragments: [{ type: 'THINK', content: '推理' }] } } }) +
      frame({ p: 'response/status', v: 'FINISHED' })))
    expect(onFinish).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    decoder.push(Buffer.from(frame({ p: 'response/fragments', o: 'APPEND', v: [{ type: 'RESPONSE', content: '最终正文' }] })))
    expect(onFinish).not.toHaveBeenCalled()
    if (ending === 'done') decoder.push(Buffer.from('data: [DONE]\n\n'))
    else decoder.finish()
    decoder.finish()
    expect(onError).not.toHaveBeenCalled()
    expect(onFinish).toHaveBeenCalledTimes(1)
    expect(onFinish.mock.calls[0]?.[0]).toMatchObject({ text: '最终正文', think: '推理' })
  })

  it.each(['done', 'eof'] as const)('reports empty thinking-only completion only at authoritative %s', (ending) => {
    const { decoder, onFinish, onError } = stream()
    decoder.push(Buffer.from(frame({ v: { response: { fragments: [{ type: 'THINK', content: '只有思考' }] } } }) +
      frame({ p: 'response/status', v: 'FINISHED' })))
    expect(onError).not.toHaveBeenCalled()
    if (ending === 'done') decoder.push(Buffer.from('data: [DONE]\n\n'))
    else decoder.finish()
    decoder.finish()
    expect(onFinish).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]?.[0]).toBe('empty')
  })

  it('keeps DeepSeek fragment type tables and token metadata independent per request', () => {
    const a = stream()
    const b = stream()
    a.decoder.push(Buffer.from(frame({ v: { response: { fragments: [{ type: 'THINK', content: '推' }] } } })))
    b.decoder.push(Buffer.from(frame({ v: { response: { fragments: [{ type: 'RESPONSE', content: '正' }], accumulated_token_usage: 19 } } })))
    a.decoder.push(Buffer.from(frame({ v: '理' })))
    b.decoder.push(Buffer.from(frame({ v: '文' })))
    expect(a.decoder.snapshot).toMatchObject({ text: '', think: '推理' })
    expect(b.decoder.snapshot).toMatchObject({ text: '正文', think: '', accumulatedTokens: 19 })
  })

  it('honors Claude snapshot replacement, duplicate snapshots and explicit completion exactly once', () => {
    const { decoder, onChange, onFinish } = stream('claude')
    for (const completion of ['first', 'first', 'first!', 'corrected']) {
      decoder.push(Buffer.from(frame({ type: 'completion', completion })))
    }
    expect(onChange).toHaveBeenCalledTimes(3)
    decoder.push(Buffer.from(frame({ stop_reason: 'end_turn' })))
    decoder.push(Buffer.from(frame({ type: 'completion', completion: 'late' })))
    decoder.finish()
    expect(onFinish).toHaveBeenCalledTimes(1)
    expect(onFinish.mock.calls[0]?.[0].text).toBe('corrected')
  })

  it('parses ChatGPT real snapshot/delta messages without appending duplicate snapshots', () => {
    const { decoder, onFinish } = stream('chatgpt')
    const message = (text: string) => ({ message: { id: 'm1', author: { role: 'assistant' }, content: { parts: [text] } } })
    for (const text of ['Hello', 'Hello', 'Hello world']) decoder.push(Buffer.from(frame(message(text))))
    decoder.push(Buffer.from(frame({ type: 'message_stream_complete' })))
    expect(onFinish).toHaveBeenCalledTimes(1)
    expect(onFinish.mock.calls[0]?.[0].text).toBe('Hello world')
  })

  it('flushes a final data frame without a newline at transport EOF', () => {
    const { decoder, onFinish } = stream()
    decoder.push(Buffer.from('data: {"v":"尾帧"}'))
    decoder.finish()
    expect(onFinish.mock.calls[0]?.[0].text).toBe('尾帧')
  })

  it('reports explicit incomplete/context exhausted/error frames, not success', () => {
    for (const [provider, terminal, reason] of [
      ['deepseek', { p: 'response/status', v: 'INCOMPLETE' }, 'incomplete'],
      ['chatgpt', { type: 'conversation_detail_metadata', banner_info: { call_to_action: ['continue_in_new_chat'] } }, 'context_exhausted'],
      ['chatgpt', { error: { message: 'quota' } }, 'server_error']
    ] as const) {
      const { decoder, onError, onFinish } = stream(provider)
      decoder.push(Buffer.from(frame(terminal)))
      decoder.finish()
      expect(onError).toHaveBeenCalledTimes(1)
      expect(onError.mock.calls[0]?.[0]).toBe(reason)
      expect(onFinish).not.toHaveBeenCalled()
    }
  })

  it('does not complete a partial reply when an SSE error event carries a JSON string', () => {
    const { decoder, onFinish, onError } = stream()
    decoder.push(Buffer.from(frame({ v: '半截' }) + 'event: error\ndata: "failed"\n\ndata: [DONE]\n\n'))
    decoder.finish()
    expect(onError).toHaveBeenCalledExactlyOnceWith('server_error', expect.objectContaining({ text: '半截' }))
    expect(onFinish).not.toHaveBeenCalled()
  })

  it('caps the total raw response bytes and reports a single explicit error', () => {
    const { decoder, onFinish, onError } = stream('deepseek', 40)
    decoder.push(Buffer.from('data: ' + 'x'.repeat(41)))
    decoder.push(Buffer.from('data: [DONE]\n\n'))
    decoder.finish()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]?.[0]).toBe('native_stream_limit')
    expect(onFinish).not.toHaveBeenCalled()
  })

  it('silences a disposed decoder, including its unfinished UTF-8 and SSE tail', () => {
    const { decoder, onChange, onFinish, onError } = stream()
    decoder.push(Buffer.from('data: {"v":"not complete'))
    decoder.dispose()
    decoder.push(Buffer.from('"}\n\n'))
    decoder.finish()
    expect(onChange).not.toHaveBeenCalled()
    expect(onFinish).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })
})

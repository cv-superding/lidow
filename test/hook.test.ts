import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseToolCalls } from '@main/bridge/parser'
import { DEEPSEEK_HOOK } from '@main/providers/hooks'
import { NativeStream, type NativeStreamSnapshot } from '@main/providers/nativeStream'

const FIXTURE = readFileSync(resolve(__dirname, 'fixtures/deepseek-sse.txt'))
const EXPECTED = '```lidow\n{"tool": "write", "input": {"path": "hello.txt", "content": "OK"}}\n```'

/** 按原始字节切片，允许分块边界落在 UTF-8 字符或 SSE 帧中间。 */
function replay(bytes: Buffer, chunkSize: number) {
  const changes: NativeStreamSnapshot[] = []
  const replies: NativeStreamSnapshot[] = []
  const errors: { reason: string; text: string }[] = []
  const stream = new NativeStream(DEEPSEEK_HOOK, {
    onChange: snapshot => changes.push(snapshot),
    onFinish: snapshot => replies.push(snapshot),
    onError: (reason, snapshot) => errors.push({ reason, text: snapshot.text })
  })
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    stream.push(bytes.subarray(offset, offset + chunkSize))
  }
  stream.finish()
  return { changes, replies, errors }
}

describe('DeepSeek 原生 SSE 字节流', () => {
  it.each([7, FIXTURE.length])('按 %i 字节分块还原完整工具代码，连续结束帧只完成一次', size => {
    const { replies, errors } = replay(FIXTURE, size)
    expect(errors).toEqual([])
    expect(replies).toHaveLength(1)
    expect(replies[0]).toMatchObject({ text: EXPECTED, think: '' })
  })

  it('同一路径 /fragments/-1/content 随片段类型切换，思考不混进流式正文', () => {
    const bytes = Buffer.from([
      'data: {"v":{"response":{"fragments":[{"type":"THINK","content":"我先想想"}]}}}',
      'data: {"p":"response/fragments/-1/content","o":"APPEND","v":"，这里要小心"}',
      'data: {"p":"response/fragments","o":"APPEND","v":[{"type":"RESPONSE","content":"正文回答"}]}',
      'data: {"p":"response/fragments/-1/content","o":"APPEND","v":"，继续"}',
      'data: {"p":"response/status","v":"FINISHED"}',
      ''
    ].join('\n\n'))
    const { changes, replies, errors } = replay(bytes, 7)
    expect(errors).toEqual([])
    expect(changes.map(snapshot => snapshot.text)).toEqual(['', '', '正文回答', '正文回答，继续'])
    expect(replies).toEqual([{ text: '正文回答，继续', think: '我先想想，这里要小心' }])
  })

  it('重复快照不重复追加，顶层 {v} 按当前片段类型归类', () => {
    const bytes = Buffer.from([
      'data: {"v":{"response":{"fragments":[{"type":"THINK","content":"用户想知道"}]}}}',
      'data: {"v":{"response":{"fragments":[{"type":"THINK","content":"用户想知道"}]}}}',
      'data: {"v":"当前目录下有什么"}',
      'data: {"p":"response/fragments/-1/content","o":"APPEND","v":"，先看文件"}',
      'data: {"p":"response/fragments","o":"APPEND","v":[{"type":"RESPONSE","content":"正文"}]}',
      'data: {"v":"回答"}',
      'data: {"p":"response/status","v":"FINISHED"}',
      ''
    ].join('\n\n'))
    const { replies, errors } = replay(bytes, 7)
    expect(errors).toEqual([])
    expect(replies).toEqual([{ text: '正文回答', think: '用户想知道当前目录下有什么，先看文件' }])
  })

  it('原始录制流还原的工具代码能解析为一次 write 调用', () => {
    const { replies, errors } = replay(FIXTURE, 7)
    expect(errors).toEqual([])
    expect(replies).toHaveLength(1)
    const parsed = parseToolCalls(replies[0]!.text)
    expect(parsed.malformed).toEqual([])
    expect(parsed.calls).toHaveLength(1)
    expect(parsed.calls[0]).toMatchObject({ name: 'write', input: { path: 'hello.txt', content: 'OK' } })
  })

  it('INCOMPLETE 报告截断并保留已收到的正文，不误报成功', () => {
    const bytes = Buffer.from([
      'data: {"p":"response/fragments","o":"APPEND","v":[{"type":"RESPONSE","content":"回答前半"}]}',
      'data: {"p":"response/status","v":"INCOMPLETE"}',
      ''
    ].join('\n\n'))
    const { replies, errors } = replay(bytes, 7)
    expect(replies).toEqual([])
    expect(errors).toEqual([{ reason: 'incomplete', text: '回答前半' }])
  })
})

import { describe, expect, it } from 'vitest'
import {
  formatObservations,
  looksLikeActionRequest,
  looksLikePlanOnlyReply,
  looksLikeToolCapabilityDenial,
  parseToolCalls,
  toolProtocolPrompt
} from '@main/bridge/parser'

describe('parseToolCalls', () => {
  it('解析单工具块并清除原文', () => {
    const reply = `我先创建文件。\n\`\`\`lidow\n{"tool":"write","input":{"path":"a.txt","content":"hi"}}\n\`\`\`\n完成。`
    const r = parseToolCalls(reply)
    expect(r.calls).toHaveLength(1)
    expect(r.calls[0]!.name).toBe('write')
    expect(r.calls[0]!.input).toEqual({ path: 'a.txt', content: 'hi' })
    expect(r.cleanText).toContain('完成。')
    expect(r.cleanText).not.toContain('lidow')
  })

  it('解析多个工具块', () => {
    const reply = '```lidow\n{"tool":"read","input":{"path":"a"}}\n```\n中间文本\n```lidow\n{"tool":"glob","input":{"pattern":"**/*.ts"}}\n```'
    const r = parseToolCalls(reply)
    expect(r.calls.map((c) => c.name)).toEqual(['read', 'glob'])
    expect(r.malformed).toHaveLength(0)
  })

  it.each(['null', 'false', '42', '"text"', '[{"tool":"ignored"}]', '', '{"tool":}'])(
    '声明块内容为 %j 时只记录坏块，并保留前后合法项和正文',
    (raw) => {
      const reply = [
        '前文',
        '```lidow\n{"tool":"first"}\n```',
        '```lidow', raw, '```',
        '中间文本',
        '```lidow\n{"tool":"second"}\n```',
        '后文'
      ].join('\n')
      const r = parseToolCalls(reply)
      expect(r.calls.map((c) => c.name)).toEqual(['first', 'second'])
      expect(r.malformed).toEqual([`${raw}\n`])
      expect(r.cleanText).toBe('前文\n\n\n中间文本\n\n后文')
    }
  )

  it('单个声明的 null 只记入 malformed，普通 JSON 示例原样保留', () => {
    const example = '```json\nnull\n```\n```json\n{"tool":}\n```'
    const r = parseToolCalls([example, '```lidow\nnull\n```'].join('\n'))
    expect(r.calls).toHaveLength(0)
    expect(r.malformed).toEqual(['null\n'])
    expect(r.cleanText).toBe(example)
  })

  it('只移除匹配位置的工具块，保留普通代码块之间的同文示例', () => {
    const example = '```text\n示例\n```\n{"tool":"sample"}\n```text\n说明\n```'
    const r = parseToolCalls([example, '正文', '```\n{"tool":"sample"}\n```', '后文'].join('\n'))
    expect(r.calls.map((c) => c.name)).toEqual(['sample'])
    expect(r.cleanText).toBe(`${example}\n正文\n\n后文`)
  })

  it.each([
    '````markdown\n```lidow\n{"tool":"sample"}\n```\n````',
    '~~~~md\n```tool\n{"tool":"sample"}\n```\n~~~~',
    '```xml\n<invoke name="example">{"tool":"sample"}</invoke>\n```',
    '```ts\nconst config = {"tool":"sample"}\n```',
    '```json\n{"config":{"tool":"sample"}}\n```',
    '```tool-example\n说明\n```'
  ])('文档围栏及其嵌套示例不是协议块，不能影响后续调用：%s', (code) => {
    const parsed = parseToolCalls(code + '\n```lidow\n{"tool":"outside"}\n```')
    expect(parsed.calls.map((c) => c.name)).toEqual(['outside'])
    expect(parsed.malformed).toEqual([])
    expect(parsed.cleanText).toBe(code)
  })

  it.each(['', 'json', 'lidow', 'tool'])('保留 %j 围栏中原本支持的顶层调用', (info) => {
    const parsed = parseToolCalls(['```' + info, '{"input":{"note":"文本"},"tool":"outside",}', '```'].join('\n'))
    expect(parsed.calls).toMatchObject([{ name: 'outside', input: { note: '文本' } }])
    expect(parsed.cleanText).toBe('')
  })

  it('容忍尾逗号', () => {
    const reply = '```lidow\n{"tool":"read","input":{"path":"a",}}\n```'
    const r = parseToolCalls(reply)
    expect(r.calls).toHaveLength(1)
  })

  it('兼容 tool/name 与 input/args 字段名', () => {
    expect(parseToolCalls('```lidow\n{"name":"read","args":{"path":"x"}}\n```').calls[0]!.name).toBe('read')
  })

  it('代码块语言标记被 DOM 污染（lidow复制下载）时仍能解析', () => {
    const reply = '```\nlidow复制下载{"tool": "bash", "command": "wc -c a.html"}\n```'
    const r = parseToolCalls(reply)
    expect(r.calls).toHaveLength(1)
    expect(r.calls[0]!.name).toBe('bash')
    expect(r.calls[0]!.input).toEqual({ command: 'wc -c a.html' })
    expect(r.cleanText).toBe('')
  })

  it('普通代码块不会被误当工具块', () => {
    const reply = '```js\nconst x = { name: "a" }\n```'
    const r = parseToolCalls(reply)
    expect(r.calls).toHaveLength(0)
    expect(r.cleanText).toBe(reply)
  })

  it('畸形 JSON 归入 malformed 并提示', () => {
    const reply = '```lidow\n{"tool":"read" "input":}\n```'
    const r = parseToolCalls(reply)
    expect(r.calls).toHaveLength(0)
    expect(r.malformed).toHaveLength(1)
  })

  it('无工具块的纯回复', () => {
    const r = parseToolCalls('# 标题\n\n正文内容')
    expect(r.calls).toHaveLength(0)
    expect(r.cleanText).toContain('正文内容')
  })

  it('拒绝缺少工具名的块', () => {
    const r = parseToolCalls('```lidow\n{"input":{}}\n```')
    expect(r.calls).toHaveLength(0)
    expect(r.malformed).toHaveLength(1)
  })
})

describe('计划型回复检测', () => {
  it('识别只说明计划、没有工具调用的短回复', () => {
    expect(looksLikePlanOnlyReply('我先查看这个仓库的内容，并确认 Lidow 的 skill 安装规则。')).toBe(true)
    expect(looksLikePlanOnlyReply('Let me check the repository first.')).toBe(true)
  })

  it('识别“我需要继续/只能给指导”这类计划停顿', () => {
    expect(looksLikePlanOnlyReply('我需要继续读 README，看看技能的目录结构，以及是否有 install.sh 等。')).toBe(true)
    expect(looksLikePlanOnlyReply('还需要先确认 Lidow 的 skills 目录位置。')).toBe(true)
  })

  it('识别模型否认本地工具能力', () => {
    expect(looksLikeToolCapabilityDenial('当前工具集受限（没有 bash/write）。所以我只能给出安装指导。')).toBe(true)
    expect(looksLikeToolCapabilityDenial('我没有文件系统访问权限，只能说明步骤。')).toBe(true)
    expect(looksLikeToolCapabilityDenial('已经安装完成，技能位于 .lidow/skills。')).toBe(false)
  })

  it('不把问句或完成答复当成计划', () => {
    expect(looksLikePlanOnlyReply('我先看一下，你希望装到哪个目录？')).toBe(false)
    expect(looksLikePlanOnlyReply('任务已完成，文件已写入 index.html。')).toBe(false)
  })

  it('只在执行型用户任务上触发催促', () => {
    expect(looksLikeActionRequest('安装一下这个 skills {https://github.com/x/y}')).toBe(true)
    expect(looksLikeActionRequest('你在干嘛')).toBe(false)
  })
})

describe('formatObservations', () => {
  it('拼装成功与失败结果', () => {
    const text = formatObservations([
      { name: 'read', ok: true, output: 'file content' },
      { name: 'bash', ok: false, output: '', error: 'timeout' }
    ])
    expect(text).toContain('【工具 read → 成功】')
    expect(text).toContain('file content')
    expect(text).toContain('【工具 bash → 失败】')
    expect(text).toContain('错误: timeout')
  })
})

describe('toolProtocolPrompt', () => {
  it('包含工具清单', () => {
    const p = toolProtocolPrompt('- read(path): 读取文件')
    expect(p).toContain('```lidow')
    expect(p).toContain('- read(path): 读取文件')
    expect(p).toContain('观察')
  })
})

describe('protocolPrompt（升级后的系统提示词）', () => {
  it('包含协议关键段与自查清单', async () => {
    const { protocolPrompt } = await import('@main/prompt/protocol')
    const p = protocolPrompt('- read(path): 读取')
    expect(p).toContain('```lidow')
    expect(p).toContain('自查清单')
    expect(p).toContain('外科手术式')
    expect(p).toContain('先读后改')
    expect(p).toContain('- read(path): 读取')
    expect(p).toContain('禁忌')
  })
})

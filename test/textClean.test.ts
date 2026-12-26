import { describe, expect, it } from 'vitest'
import { stripCitationMarkers, stripToolArtifacts } from '../src/renderer/src/textClean'

/**
 * 渲染侧清理：用户截图里的"乱码"就是整段 DSML 被当正文渲染。
 * 夹具取自真实回复，包含参数里裹着整份 HTML 的情形。
 */
describe('stripToolArtifacts', () => {
  it('剔除 DSML 整段调用，只留正文', () => {
    const text = [
      '我来创建这个文件。',
      '',
      '<｜｜DSML｜｜ calls> <｜｜DSML｜｜ invoke name="write"> <｜｜DSML｜｜ parameter name="path" string="true">pelican-bike.html</｜｜DSML｜｜ parameter>',
      '<｜｜DSML｜｜ parameter name="content" string="true"><!DOCTYPE html><html><body>鹈鹕</body></html></｜｜DSML｜｜ parameter>',
      '</｜｜DSML｜｜ invoke> </｜｜DSML｜｜ calls>'
    ].join('\n')
    const out = stripToolArtifacts(text)
    expect(out).toBe('我来创建这个文件。')
    expect(out).not.toContain('DSML')
    expect(out).not.toContain('DOCTYPE')
  })

  it('剔除 ¶lidow 工具块', () => {
    const text = '好的，写入：\n```lidow\n{"tool":"write","input":{"path":"a.txt"}}\n```\n完成。'
    const out = stripToolArtifacts(text)
    expect(out).toContain('好的，写入：')
    expect(out).toContain('完成。')
    expect(out).not.toContain('"tool"')
  })

  it('语言标记被 DOM 污染（lidow复制下载）的代码块也要剔除', () => {
    const text = '结果：\n```\nlidow复制下载{"tool": "bash", "command": "ls"}\n```\n完成。'
    const out = stripToolArtifacts(text)
    expect(out).toContain('结果：')
    expect(out).toContain('完成。')
    expect(out).not.toContain('"tool"')
    expect(out).not.toContain('复制下载')
  })

  it('示例代码里的缩进、空行和引用字样应原样保留，清理仅作用于外部正文', () => {
    const example = '~~~~text\n    [reference:7]\n\n\n```\n\t\t末行\n~~~~'
    const raw = '回答[reference:0]\n\n' + example + '\n\n结束[reference:2]'
    expect(stripCitationMarkers(stripToolArtifacts(raw))).toBe('回答\n\n' + example + '\n\n结束')
  })

  it('隐藏尚未闭合的工具围栏，长围栏内的短反引号不是结束标记', () => {
    const hidden = '正文\n\n````lidow\n{"tool":"write","input":"```"}\n参数'
    expect(stripToolArtifacts(hidden)).toBe('正文')
    expect(stripToolArtifacts(hidden + '\n````\n后文')).toBe('正文\n\n后文')
    expect(stripToolArtifacts('正文\n~~~tool\n调用')).toBe('正文')
  })

  it('清理旧的行内工具调用和带空白的 DSML，保留正常示例里的同名标签', () => {
    expect(stripToolArtifacts('执行：```lidow\n{"tool":"read"}\n```\n完成')).toBe('执行：\n完成')
    expect(stripToolArtifacts('执行：```tool\n参数还没结束')).toBe('执行：')
    expect(stripToolArtifacts('执行：< ｜｜ DSML ｜｜ invoke name="read">参数')).toBe('执行：')
    const code = '```xml\n<invoke name="read">示例</invoke>\n```'
    expect(stripToolArtifacts(code)).toBe(code)
  })

  it('夹在两个代码块之间的引用仍应清理，思考快照后不显示多余代码', () => {
    const code = '```js\nlet i = 1\n```'
    const text = code + '\n\n有用的正文[reference:2]\n已思考（用时 5 秒）旧快照\n' + code
    expect(stripCitationMarkers(text)).toBe(code + '\n\n有用的正文')
  })

  it.each([
    '````markdown\n```lidow\n{"tool":"read","input":{"path":"demo"}}\n```\n````',
    '~~~~md\n~~~tool\n{"tool":"read"}\n~~~\n~~~~',
    '```ts\nconst config = { "tool": selected }\n```',
    '```json\n{"config":{"tool":"brush"}}\n```',
    '```json\n{"name":"palette","config":{"tool":"brush"}}\n```',
    '```text\n{"tool":"sample"}\n```',
    '~~~~json\n{"tool":"sample"}\n~~~~',
    '````json\n{"tool":"sample"}\n````',
    '```tool-example\n说明\n```'
  ])('同名字段和嵌套协议示例按原文展示：%s', (sample) => {
    expect(stripToolArtifacts(sample)).toBe(sample)
  })

  it('空语言和 JSON 围栏仍隐藏顶层调用、尾逗号、未到达结尾的参数', () => {
    for (const info of ['', 'json', 'tool', 'lidow']) {
      const partial = '执行\n```' + info + '\n{"tool": "write", "input": {"content":"参数'
      expect(stripToolArtifacts(partial)).toBe('执行')
      expect(stripToolArtifacts(partial + '"},}\n```\n结束')).toBe('执行\n结束')
    }
    expect(stripToolArtifacts('```lidow\n{"name":"read","args":{"path":"参数"}}\n```')).toBe('')
    expect(stripToolArtifacts('执行\nlidow复制下载{"tool":"read","path":"参数"}\n```\n结束')).toBe('执行\n结束')
  })

  it('完整 XML 与 DSML 调用只删除各自的区间，包括跨越参数中 Markdown 的情形', () => {
    const xml = '<invoke name="write"><parameter name="content">\n```txt\n参数\n```\n</parameter></invoke>'
    const dsml = '< ｜ ｜ DSML ｜ ｜ calls><｜｜DSML｜｜invoke name="read">参数</｜｜DSML｜｜invoke>容器内部</｜｜DSML｜｜calls>'
    expect(stripToolArtifacts('前文' + xml + '中间' + dsml + '**结尾**')).toBe('前文中间**结尾**')
    expect(stripToolArtifacts('甲' + xml + '乙' + xml + '丙')).toBe('甲乙丙')
    expect(stripToolArtifacts('甲' + xml + '乙' + xml.slice(0, -9))).toBe('甲乙')
  })

  it('参数中围栏里的伪闭合标签不能提前恢复正文，真正闭合后再恢复', () => {
    const partial = '开头<invoke name="write"><parameter name="content">\n```xml\n</parameter></invoke>\n```\n仍是参数'
    expect(stripToolArtifacts(partial)).toBe('开头')
    expect(stripToolArtifacts(partial + '\n</parameter></invoke>结束')).toBe('开头结束')
  })

  it('遗留的复制下载调用不在字符串里的反引号处提前结束', () => {
    const partial = '前文\nlidow复制下载{"tool":"write","content":"示例 ``` 仍是参数'
    expect(stripToolArtifacts(partial)).toBe('前文')
    expect(stripToolArtifacts(partial + '"}\n```\n结束')).toBe('前文\n结束')
  })

  it('外层容器、参数未闭合或只有 DSML 参数时不泄漏片段', () => {
    for (const fragment of [
      '<calls><invoke name="read">参数</invoke>容器内文\n```js\n更多参数',
      '<invoke name="write"><parameter name="content">文本中 </invoke> 之后还是参数',
      '<｜｜DSML｜｜parameter name="path">参数',
      '<｜｜DSML｜｜invoke id="x" name="read">参数'
    ]) expect(stripToolArtifacts('前文' + fragment)).toBe('前文')
  })

  it('行内、缩进和引用中的代码保留字面标记，不影响相邻正文清理', () => {
    const example = [
      '``<invoke name="demo">`[reference:7]`` 和 `<calls>`',
      '',
      '    <invoke name="read">[reference:8]',
      '',
      '> ~~~xml',
      '> <invoke name="read">[reference:9]',
      '> ~~~'
    ].join('\n')
    const raw = example + '\n\n完成[reference:1]<invoke name="read">参数'
    expect(stripCitationMarkers(stripToolArtifacts(raw))).toBe(example + '\n\n完成')
  })

  it('普通文本保持原样', () => {
    const text = '这个项目的主入口在 src/main.tsx，用到了 React 18。'
    expect(stripToolArtifacts(text)).toBe(text)
  })

  it('参数里的大段 HTML 不会漏进正文', () => {
    const text = '生成中\n<｜｜DSML｜｜invoke name="write"><｜｜DSML｜｜parameter name="content"><div>这里是页面内容</div>'
    const out = stripToolArtifacts(text)
    expect(out).toBe('生成中')
    expect(out).not.toContain('页面内容')
  })

  it('通用 XML invoke（无 DSML 标记）也会被清掉', () => {
    const text = '处理：\n<calls><invoke name="read"><parameter name="path">a.txt</parameter></invoke></calls>'
    const out = stripToolArtifacts(text)
    expect(out).toBe('处理：')
  })
})

describe('stripCitationMarkers', () => {
  it('剔除 DeepSeek 搜索引用角标，保留正文', () => {
    expect(stripCitationMarkers('晴到晴间多云，白天回暖尚可，夜间降温快[reference:0]。')).toBe(
      '晴到晴间多云，白天回暖尚可，夜间降温快。'
    )
    expect(stripCitationMarkers('风力 3~4 级[reference:4]，空气质量良[reference:5]。')).toBe(
      '风力 3~4 级，空气质量良。'
    )
  })

  it('没有角标时保持原样', () => {
    const text = '这个项目的主入口在 src/main.tsx。'
    expect(stripCitationMarkers(text)).toBe(text)
  })

  it('只在整条回复开头去掉思考和搜索头，保留后续正文和代码的首行缩进', () => {
    const code = '    x = 1\n        y = 2'
    expect(stripToolArtifacts(code)).toBe(code)
    expect(stripCitationMarkers('已思考（用时 4 秒）\n搜索到 3 个网页\n' + code)).toBe(code)
    const fenced = '```ts\nlet i = 1;\n```'
    const text = '\n已思考（用时 4 秒）\n' + fenced + '\n搜索到 2 个网页是检索条件[reference:1]'
    expect(stripCitationMarkers(text)).toBe(fenced + '\n搜索到 2 个网页是检索条件')
    expect(stripCitationMarkers(fenced + '\n已深度思考（用时 9 秒）重复快照')).toBe(fenced)
  })

  it('未闭合代码尾部空行、空格和引用字样保留，不被全局 trim 吞掉', () => {
    const code = '```py\n    return "[reference:2]"  \n\n    '
    expect(stripCitationMarkers(stripToolArtifacts(code))).toBe(code)
  })

  it('历史轮次正文后又粘进整段已思考快照时，只保留正文', () => {
    const text =
      '济南今天晴，11~23℃。\n\n提醒：早晚温差大。\n已思考（用时 10 秒）搜索到 12 个网页济南今天晴，11~23℃。提醒：早晚温差大。'
    expect(stripCitationMarkers(text)).toBe('济南今天晴，11~23℃。\n\n提醒：早晚温差大。')
  })
})

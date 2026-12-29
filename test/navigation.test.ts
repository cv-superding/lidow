import { describe, expect, it } from 'vitest'
import { externalHttpUrl, isPlatformAuthNavigation, webviewNavigation } from '../src/shared/navigation'
import { readFileSync } from 'node:fs'

describe('网页安全导航', () => {
  it('只允许规范化的 HTTP(S) 外部地址', () => {
    expect(externalHttpUrl('  https://example.com/help?a=1  ')).toBe(
      'https://example.com/help?a=1'
    )
    expect(externalHttpUrl('http://example.com')).toBe('http://example.com/')
    expect(externalHttpUrl('javascript:alert(1)')).toBeNull()
    expect(externalHttpUrl('file:///C:/secret.txt')).toBeNull()
    expect(externalHttpUrl('https://user:pass@example.com')).toBeNull()
    expect(externalHttpUrl('https://example.com/hello\nworld')).toBeNull()
    expect(externalHttpUrl('not a url')).toBeNull()
  })

  it('保留平台同源导航、将有效跨源导航外开并阻止不安全协议', () => {
    expect(
      webviewNavigation('https://chat.example.com/session', 'https://chat.example.com/new')
    ).toBe('internal')
    expect(
      webviewNavigation('https://chat.example.com/session', 'https://docs.example.org/help')
    ).toBe('external')
    expect(webviewNavigation('https://chat.example.com/session', 'file:///C:/secret.txt')).toBe(
      'blocked'
    )
    expect(
      webviewNavigation('about:blank', 'https://chat.example.com/', ['https://chat.example.com'])
    ).toBe('internal')
    expect(webviewNavigation('about:blank', 'https://evil.example/')).toBe('external')
    expect(webviewNavigation('about:blank', 'file:///C:/secret.txt')).toBe('blocked')
  })

  it('平台自身登录域的跨子域往返仍留在 webview，其他跨源链接继续外开', () => {
    expect(isPlatformAuthNavigation('https://chatgpt.com/', 'https://auth.openai.com/log-in')).toBe(true)
    expect(isPlatformAuthNavigation('https://auth.openai.com/', 'https://chatgpt.com/')).toBe(true)
    expect(isPlatformAuthNavigation('https://claude.ai/', 'https://console.anthropic.com/')).toBe(true)
    expect(isPlatformAuthNavigation('https://chatgpt.com/', 'https://evil.example/')).toBe(false)
    expect(isPlatformAuthNavigation('https://chatgpt.com/', 'https://openai.com.evil.example/')).toBe(false)
  })

  it('主进程拒绝弹窗，只外开安全跨源地址并检查主框架重定向', () => {
    const source = readFileSync('src/main/app/context.ts', 'utf8')
    expect(source).toContain("return { action: 'deny' }")
    expect(source).toContain("wc.on('will-navigate', routeNavigation)")
    expect(source).toContain('if (isMainFrame) routeNavigation(event, url)')
    expect(source).toContain("if (action === 'external') openBrowserLink(url, sessionId)")
    expect(source).toContain("if (process.env.LIDOW_WEB_SERVER === '1')")
    expect(source).toContain("actionLabel: '在新标签页打开'")
    const helper = readFileSync('src/shared/navigation.ts', 'utf8')
    expect(helper).toContain('if (url.username || url.password) return null')
  })
})

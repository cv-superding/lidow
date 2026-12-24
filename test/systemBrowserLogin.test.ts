import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/lidow-test' } }))

import { pickSessionCookies } from '@main/app/systemBrowserLogin'

function cookie(domain: string, name: string): {
  name: string
  value: string
  domain: string
  path: string
  expires: number
  httpOnly: boolean
  secure: boolean
  session: boolean
} {
  return {
    name,
    value: 'v',
    domain,
    path: '/',
    expires: 0,
    httpOnly: true,
    secure: true,
    session: true
  }
}

describe('系统浏览器登录态识别', () => {
  it('ChatGPT 只认 next-auth 会话 Cookie，忽略中间态和无关域', () => {
    const picked = pickSessionCookies(
      [
        cookie('.chatgpt.com', '__Secure-next-auth.session-token'),
        cookie('.chatgpt.com', '__Host-next-auth.csrf-token'),
        cookie('auth.openai.com', 'state'),
        cookie('.google.com', 'SID'),
        cookie('.example.com', '__Secure-next-auth.session-token')
      ],
      'chatgpt.com'
    )
    expect(picked.map((c) => c.name)).toEqual(['__Secure-next-auth.session-token'])
  })

  it('Gemini 认 Google 主会话 Cookie，不把普通 Cookie 当登录成功', () => {
    const picked = pickSessionCookies(
      [
        cookie('.google.com', 'SID'),
        cookie('.google.com', '__Secure-1PSID'),
        cookie('.google.com', 'NID'),
        cookie('.gstatic.com', 'SID'),
        cookie('.example.com', 'SID')
      ],
      'gemini.google.com'
    )
    expect(picked.map((c) => c.name).sort()).toEqual(['SID', '__Secure-1PSID'].sort())
  })

  it('Claude 只认 sessionKey', () => {
    const picked = pickSessionCookies(
      [cookie('.claude.ai', 'sessionKey'), cookie('.claude.ai', 'intercom-session'), cookie('.anthropic.com', 'x')],
      'claude.ai'
    )
    expect(picked.map((c) => c.name)).toEqual(['sessionKey'])
  })

  it('没有会话 Cookie 时返回空，交给后续登录流程', () => {
    expect(pickSessionCookies([cookie('.chatgpt.com', 'oai-did')], 'chatgpt.com')).toEqual([])
  })
})

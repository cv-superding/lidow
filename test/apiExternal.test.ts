// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../src/renderer/src/api'

const invoke = vi.fn(async () => true)
const openedWindow = { opener: window, location: { replace: vi.fn() } } as unknown as Window
const originalWebMode = (window as unknown as { __LIDOW_WEB__?: boolean }).__LIDOW_WEB__

Object.defineProperty(window, 'lidow', {
  configurable: true,
  value: { invoke, onEvent: vi.fn() }
})

afterEach(() => {
  vi.restoreAllMocks()
  invoke.mockClear()
  Object.defineProperty(window, '__LIDOW_WEB__', {
    configurable: true,
    value: originalWebMode
  })
})

describe('外链打开目标', () => {
  it('Web 模式从用户浏览器打开安全外链，不请求服务端桌面 shell', async () => {
    Object.defineProperty(window, '__LIDOW_WEB__', { configurable: true, value: true })
    const open = vi.spyOn(window, 'open').mockReturnValue(openedWindow)

    await expect(api.openExternal('https://example.com/docs')).resolves.toBe(true)

    expect(open).toHaveBeenCalledWith('', '_blank')
    expect(openedWindow.opener).toBeNull()
    expect(openedWindow.location.replace).toHaveBeenCalledWith('https://example.com/docs')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('Web 模式拒绝危险协议或浏览器拦截的新标签', async () => {
    Object.defineProperty(window, '__LIDOW_WEB__', { configurable: true, value: true })
    const open = vi.spyOn(window, 'open').mockReturnValue(null)

    await expect(api.openExternal('javascript:alert(1)')).resolves.toBe(false)
    expect(open).not.toHaveBeenCalled()
    await expect(api.openExternal('https://example.com')).resolves.toBe(false)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('桌面模式仍通过已验证的主进程外链处理器', async () => {
    Object.defineProperty(window, '__LIDOW_WEB__', { configurable: true, value: false })

    await expect(api.openExternal('https://example.com')).resolves.toBe(true)

    expect(invoke).toHaveBeenCalledWith('openExternal', ['https://example.com'])
  })
})

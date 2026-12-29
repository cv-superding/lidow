// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComposerToggle } from '../src/renderer/src/components/ComposerToggle'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root | undefined
let container: HTMLDivElement
const onToggle = vi.fn()
function render(state: boolean | null, available = true, busy = false): HTMLButtonElement {
  container ??= document.createElement('div')
  if (!root) { document.body.append(container); root = createRoot(container) }
  act(() => root!.render(createElement(ComposerToggle, {
    label: '深度思考', icon: createElement('svg'), state, available, busy, onToggle
  })))
  return container.querySelector('button')!
}
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  container?.remove()
  onToggle.mockClear()
})

describe('输入区平台开关语义与反馈', () => {
  it.each([true, false])('显示平台读回的 %s 状态与原生按钮语义', (state) => {
    const el = render(state)
    expect(el.getAttribute('aria-pressed')).toBe(String(state))
    expect(el.textContent).toContain(state ? '已开' : '已关')
    expect(el.type).toBe('button')
    expect(el.getAttribute('aria-label')).toContain('深度思考')
    expect(el.getAttribute('aria-label')).toContain(state ? '已开' : '已关')
    expect(document.getElementById(el.getAttribute('aria-describedby')!)?.textContent).toBe(state ? '已开' : '已关')
    expect(el.querySelector('svg')?.parentElement?.getAttribute('aria-hidden')).toBe('true')
  })
  it('未知状态不冒充关闭态；按钮仍可请求平台切换', () => {
    const el = render(null)
    expect(el.textContent).toContain('待确认')
    expect(el.hasAttribute('aria-pressed')).toBe(false)
    act(() => el.click())
    expect(onToggle).toHaveBeenCalledOnce()
    expect(el.textContent).toContain('待确认')
  })
  it('点击不乐观改变平台读回的状态', () => {
    const el = render(false)
    el.focus()
    expect(document.activeElement).toBe(el)
    act(() => el.click())
    expect(onToggle).toHaveBeenCalledOnce()
    expect(el.getAttribute('aria-pressed')).toBe('false')
    render(true)
    expect(el.getAttribute('aria-pressed')).toBe('true')
  })
  it('页面未就绪不沿用旧会话状态', () => {
    const el = render(true, false)
    expect(el.disabled).toBe(true)
    expect(el.getAttribute('data-active')).toBe('false')
    expect(el.hasAttribute('aria-pressed')).toBe(false)
    expect(el.textContent).toContain('未就绪')
    act(() => el.click())
    expect(onToggle).not.toHaveBeenCalled()
  })
  it('任务进行中禁止重复切换但保留已读状态', () => {
    const el = render(true, true, true)
    expect(el.disabled).toBe(true)
    expect(el.title).toContain('任务进行中')
    expect(el.textContent).toContain('已开')
    act(() => el.click())
    expect(onToggle).not.toHaveBeenCalled()
  })
})

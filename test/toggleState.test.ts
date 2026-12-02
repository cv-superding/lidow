import { describe, expect, it } from 'vitest'
import { readToggleState } from '../src/shared/toggleState'

const toggle = (attributes: Record<string, string>): Element =>
  ({ getAttribute: (name: string) => attributes[name] ?? null }) as Element

describe('网页功能开关状态读取', () => {
  it('aria 状态优先，明确区分打开和关闭', () => {
    expect(readToggleState(toggle({ 'aria-pressed': 'true', class: 'inactive' }))).toBe(true)
    expect(readToggleState(toggle({ 'aria-pressed': 'false', class: 'active' }))).toBe(false)
    expect(readToggleState(toggle({ 'aria-checked': 'false' }))).toBe(false)
  })

  it('识别常见语义标记而非主题背景颜色', () => {
    expect(readToggleState(toggle({ 'data-state': 'checked' }))).toBe(true)
    expect(readToggleState(toggle({ 'data-state': 'off' }))).toBe(false)
    expect(readToggleState(toggle({ class: 'ds-toggle-button active' }))).toBe(true)
    expect(readToggleState(toggle({ class: 'ds-toggle-button inactive' }))).toBe(false)
    expect(readToggleState(toggle({ class: 'ds-toggle-button unselected' }))).toBe(false)
  })

  it('无可靠状态标记时保持未知，而不是误报开启', () => {
    expect(readToggleState(null)).toBeNull()
    expect(readToggleState(toggle({ class: 'ds-toggle-button' }))).toBeNull()
    expect(readToggleState(toggle({ 'data-state': 'unknown', class: 'button' }))).toBeNull()
  })
})

/** null 表示页面没有可靠状态标记；不能凭背景色猜测为开启或关闭。 */
export type ToggleValue = boolean | null

interface ToggleElement {
  getAttribute(name: string): string | null
}

export function readToggleState(el: ToggleElement | null): ToggleValue {
  if (!el) return null
  for (const attr of ['aria-pressed', 'aria-checked']) {
    const value = el.getAttribute(attr)
    if (value === 'true') return true
    if (value === 'false') return false
  }
  const state = el.getAttribute('data-state')
  if (state === 'checked' || state === 'on') return true
  if (state === 'unchecked' || state === 'off') return false
  const cls = el.getAttribute('class') ?? ''
  // 先排除否定标记，避免 not-active / unselected 一类词误报为开启。
  if (/(^|[\s_-])(inactive|unselected|unchecked|off|not-active)([\s_-]|$)/i.test(cls))
    return false
  if (/(^|[\s_-])(active|selected|checked|on)([\s_-]|$)/i.test(cls)) return true
  return null
}

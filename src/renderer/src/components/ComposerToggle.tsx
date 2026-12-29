import { useId } from 'react'
import type { ReactNode } from 'react'
import type { ToggleValue } from '@shared/toggleState'

/** 只呈现平台读回的状态；点击本身不代表切换成功。 */
export function ComposerToggle({
  label,
  icon,
  state,
  available,
  busy,
  onToggle
}: {
  label: string
  icon: ReactNode
  state: ToggleValue
  available: boolean
  busy: boolean
  onToggle: () => void
}): React.JSX.Element {
  const statusId = useId()
  const status = !available ? '未就绪' : state === null ? '待确认' : state ? '已开' : '已关'
  const hint = !available
    ? `当前网页未检测到${label}开关`
    : state === null
      ? `${label}状态未确认，请以平台网页为准`
      : `${label}${status}，点击${state ? '关闭' : '开启'}`
  const accessibleLabel = `${label}，${status}${available && state !== null ? `，点击${state ? '关闭' : '开启'}` : ''}`
  return (
    <button
      type="button"
      className="composer-chip composer-toggle"
      data-active={available && state === true}
      aria-label={accessibleLabel}
      aria-describedby={statusId}
      aria-pressed={available && state !== null ? state : undefined}
      disabled={busy || !available}
      title={busy ? `${hint}（任务进行中，暂不可切换）` : hint}
      onClick={onToggle}
    >
      <span aria-hidden="true">{icon}</span>
      <span>{label}</span>
      <span id={statusId} className="composer-toggle-status">{status}</span>
    </button>
  )
}

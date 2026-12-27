import type { ReactNode } from 'react'
import clsx from 'clsx'

export function ViewChip({
  active,
  onClick,
  label,
  color,
  icon,
}: {
  active: boolean
  onClick: () => void
  label: string
  color?: string
  icon?: ReactNode
}) {
  return (
    <button
      onClick={onClick}
      className={clsx(
        'seg-item',
        active && 'seg-item-active',
      )}
    >
      {color && <span className="h-[7px] w-[7px] rounded-full" style={{ background: color }} />}
      {icon}
      {label}
    </button>
  )
}

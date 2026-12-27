import { isShared, type Person } from '@/lib/accounts'
import { money } from '@/lib/format'

/** Ile przychodu w tym kwartale zostało osobie do limitu działalności nierejestrowanej. */
export function QuarterLimitBar({
  person,
  showName,
  color,
  revenue,
  limit,
  currency,
}: {
  person: Person<{ name: string }>
  showName: boolean
  color: string
  revenue: number
  limit: number
  currency: string
}) {
  const left = Math.max(0, limit - revenue)
  const pct = Math.min(100, (revenue / limit) * 100)
  const title = isShared(person)
    ? `Limit kwartalny osoby ${person.name} (${person.accounts.map((a) => a.name).join(', ')}): ${money(limit, currency)}`
    : `Limit kwartalny: ${money(limit, currency)}`
  return (
    <div className="mt-1" title={title}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-[12px] text-ink-500">
        <span>{showName ? `Do limitu (${person.name})` : 'Do limitu'}</span>
        <span className="font-semibold tabular-nums text-ink-900">{left > 0 ? money(left, currency) : 'osiągnięty'}</span>
      </div>
      <div
        className="mt-1 h-1.5 overflow-hidden rounded-full bg-ink-100"
        role="progressbar"
        aria-label={`${person.name}: ${Math.round(pct)}% kwartalnego limitu`}
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="h-full rounded-full" style={{ width: `${pct}%`, background: color }} />
      </div>
    </div>
  )
}

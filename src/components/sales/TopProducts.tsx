import { TrendingUp } from 'lucide-react'
import clsx from 'clsx'
import { money, pluralPl } from '@/lib/format'
import type { TopProduct as TopProductRow } from '@/lib/topProducts'

/** Ranking modeli: łączny zysk, sprzedane sztuki i rozmiary, które schodzą. */
export function TopProducts({
  items,
  total,
  expanded,
  onToggle,
  currency,
}: {
  items: TopProductRow[]
  total: number
  expanded: boolean
  onToggle: () => void
  currency: string
}) {
  const maxProfit = Math.max(...items.map((i) => i.profit), 1)
  return (
    <div className="card mb-5 overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-ink-100 px-4 py-3">
        <span className="flex items-center gap-2 text-sm font-semibold text-ink-800">
          <TrendingUp size={16} className="text-emerald-600" />
          Najlepiej prosperujące
        </span>
        <span className="text-xs text-ink-400">wg łącznego zysku</span>
      </div>
      <ol>
        {items.map((t, i) => (
          <li key={t.key} className="flex items-center gap-3 border-b border-ink-50 px-4 py-3 last:border-0">
            <span className="w-5 shrink-0 text-center text-sm font-semibold tabular-nums text-ink-400">{i + 1}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-ink-900" title={t.name}>{t.name}</p>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-500">
                <span className="tabular-nums">
                  {t.units} {pluralPl(t.units, 'sztuka', 'sztuki', 'sztuk')}
                </span>
                <span className="tabular-nums">śr. {money(t.profit / t.units, currency)} / szt.</span>
                {t.sizes.length > 0 && <span>rozm. {t.sizes.join(', ')}</span>}
              </div>
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-ink-100">
                <div
                  className="h-full rounded-full bg-emerald-500"
                  style={{ width: `${Math.max(0, (t.profit / maxProfit) * 100)}%` }}
                />
              </div>
            </div>
            <div className="shrink-0 text-right">
              <p className={clsx('font-semibold tabular-nums', t.profit >= 0 ? 'text-emerald-600' : 'text-red-500')}>
                {money(t.profit, currency)}
              </p>
              <p className="text-xs tabular-nums text-ink-400">{money(t.revenue, currency)}</p>
            </div>
          </li>
        ))}
      </ol>
      {total > 5 && (
        <button
          type="button"
          onClick={onToggle}
          className="w-full border-t border-ink-100 px-4 py-2.5 text-xs font-medium text-ink-500 transition hover:bg-ink-50/50"
        >
          {expanded ? 'Pokaż mniej' : `Pokaż więcej (${Math.min(total, 15) - 5})`}
        </button>
      )}
    </div>
  )
}

import { ChevronDown, Pencil, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import { deleteEntity } from '@/db/db'
import type { Expense, Sale } from '@/db/types'
import { toast } from '@/state/toast'
import { EXPENSE_KIND_LABELS, SALE_STATUS_LABELS } from '@/lib/constants'
import { dateShort, money, profitOf } from '@/lib/format'
import { deleteSaleAndRestock } from '@/lib/productActions'

async function removeSale(id: string) {
  if (!window.confirm('Usunąć ten wpis sprzedaży?')) return
  const restocked = await deleteSaleAndRestock(id)
  toast.success(restocked ? 'Usunięto wpis — przedmiot wrócił do magazynu 📦' : 'Usunięto wpis.')
}

async function removeExpense(id: string) {
  if (!window.confirm('Usunąć ten koszt?')) return
  await deleteEntity('expenses', id)
  toast.success('Usunięto koszt.')
}

/** Zwijana tabela sprzedaży z widoku (edycja otwiera SaleModal w stronie). */
export function SalesTable({
  sales,
  accName,
  collapsed,
  onToggle,
  onEdit,
}: {
  sales: Sale[]
  accName: (id?: string) => string
  collapsed: boolean
  onToggle: () => void
  onEdit: (s: Sale) => void
}) {
  return (
    <div className="card overflow-hidden">
      <CollapseHeader
        label="Sprzedaże"
        count={sales.length}
        collapsed={collapsed}
        onToggle={onToggle}
        controls="sales-table-panel"
      />
      <div
        id="sales-table-panel"
        hidden={collapsed}
        className="overflow-x-auto border-t border-ink-100"
      >
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-ink-100 text-left text-xs uppercase tracking-wide text-ink-400">
              <th className="px-4 py-3 font-semibold">Data</th>
              <th className="px-4 py-3 font-semibold">Produkt</th>
              <th className="px-4 py-3 font-semibold">Konto</th>
              <th className="px-4 py-3 text-right font-semibold">Cena</th>
              <th className="px-4 py-3 text-right font-semibold">Zysk</th>
              <th className="px-4 py-3 font-semibold">Status</th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody>
            {sales.map((s) => {
              const p = profitOf(s)
              return (
                <tr key={s.id} className="border-b border-ink-50 last:border-0 hover:bg-ink-50/50">
                  <td className="whitespace-nowrap px-4 py-3 text-ink-500">{dateShort(s.soldAt)}</td>
                  <td className="px-4 py-3">
                    <p className="font-medium text-ink-900">{s.productName}</p>
                    {s.brand && <p className="text-xs text-ink-400">{s.brand}</p>}
                  </td>
                  <td className="px-4 py-3 text-ink-500">{accName(s.accountId)}</td>
                  <td className="px-4 py-3 text-right font-medium tabular-nums">{money(s.salePrice, s.currency)}</td>
                  <td className={clsx('px-4 py-3 text-right font-semibold tabular-nums', p.profit >= 0 ? 'text-emerald-600' : 'text-red-500')}>
                    {money(p.profit, s.currency)}
                  </td>
                  <td className="px-4 py-3">
                    <span className="chip">{SALE_STATUS_LABELS[s.status]}</span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-1">
                      <button onClick={() => onEdit(s)} className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-100 hover:text-ink-700">
                        <Pencil size={14} />
                      </button>
                      <button onClick={() => removeSale(s.id)} className="rounded-lg p-1.5 text-ink-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** Zwijana tabela kosztów promocji z widoku (edycja otwiera ExpenseModal w stronie). */
export function ExpensesTable({
  expenses,
  accName,
  collapsed,
  onToggle,
  onEdit,
}: {
  expenses: Expense[]
  accName: (id?: string) => string
  collapsed: boolean
  onToggle: () => void
  onEdit: (e: Expense) => void
}) {
  return (
    <div className="card overflow-hidden">
      <CollapseHeader
        label="Koszty"
        count={expenses.length}
        collapsed={collapsed}
        onToggle={onToggle}
        controls="expenses-table-panel"
      />
      <div id="expenses-table-panel" hidden={collapsed} className="overflow-x-auto border-t border-ink-100">
        <table className="w-full text-sm">
          <tbody>
            {expenses.map((e) => (
              <tr key={e.id} className="border-b border-ink-50 last:border-0 hover:bg-ink-50/50">
                <td className="whitespace-nowrap px-4 py-2.5 text-ink-500">{dateShort(e.incurredAt)}</td>
                <td className="px-4 py-2.5">
                  <span className="font-medium text-ink-900">{e.description}</span>
                  <span className="ml-2 chip">{EXPENSE_KIND_LABELS[e.kind]}</span>
                </td>
                <td className="px-4 py-2.5 text-ink-500">{accName(e.accountId)}</td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-amber-700 dark:text-amber-400">
                  −{money(e.amount, e.currency)}
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex justify-end gap-1">
                    <button onClick={() => onEdit(e)} className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-100 hover:text-ink-700">
                      <Pencil size={14} />
                    </button>
                    <button onClick={() => removeExpense(e.id)} className="rounded-lg p-1.5 text-ink-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400">
                      <Trash2 size={14} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function CollapseHeader({
  label,
  count,
  collapsed,
  onToggle,
  controls,
}: {
  label: string
  count: number
  collapsed: boolean
  onToggle: () => void
  controls: string
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={!collapsed}
      aria-controls={controls}
      className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-ink-50/50"
    >
      <span className="flex items-center gap-2 text-sm font-semibold text-ink-800">
        <ChevronDown size={16} className={clsx('text-ink-400 transition-transform', collapsed && '-rotate-90')} />
        {label}
        <span className="rounded-full bg-ink-100 px-2 py-0.5 text-xs font-medium tabular-nums text-ink-500">{count}</span>
      </span>
      <span className="text-xs font-medium text-ink-400">{collapsed ? 'Pokaż' : 'Ukryj'}</span>
    </button>
  )
}

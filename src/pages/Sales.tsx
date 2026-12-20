import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { BookOpen, ChevronDown, Download, Loader2, Pencil, Plus, Trash2, TrendingUp, Upload, Users, Wallet } from 'lucide-react'
import clsx from 'clsx'
import { db, deleteEntity, putEntity } from '@/db/db'
import type { Expense, Sale, SaleStatus } from '@/db/types'
import { uid } from '@/lib/id'
import { useSettings } from '@/state/settings'
import { toast } from '@/state/toast'
import { EXPENSE_KIND_LABELS, SALE_STATUS_LABELS } from '@/lib/constants'
import { accountLabel, isBanned, people, personKey, usableDefaultAccount, type Person } from '@/lib/accounts'
import { aggregateProfit, dateFromInput, dateInputValue, dateShort, money, percent, pluralPl, profitOf } from '@/lib/format'
import { deleteSaleAndRestock, restockOnRefund, shouldRestockOnSave } from '@/lib/productActions'
import { toCsv, downloadText } from '@/lib/csv'
import { saleExtras } from '@/lib/extraFields'
import {
  SALES_PERIOD_LABELS,
  dailySalesRecord,
  inRange,
  periodRange,
  quarterLimit,
  quarterRevenueByAccount,
  type SalesPeriod,
} from '@/lib/salesRecord'
import { addImageFromFile, getImageBlob } from '@/lib/images'
import { topProducts, type TopProduct as TopProductRow } from '@/lib/topProducts'
import { PromotionScreenshotField, type PromotionReadResult } from '@/components/PromotionScreenshotField'
import { normalizeDuration, PROMO_DURATIONS, type PromotionFlags } from '@/lib/promotionScreenshot'
import { Button, EmptyState, Field, Modal, MoreFields, NumberInput, Select, StatCard, TextArea, TextInput, SectionTitle } from '@/components/ui'
import { ImportSalesModal } from '@/components/ImportSalesModal'

/** Nazwa konta w nazwie pliku — bez znaków niedozwolonych w systemach plików. */
function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'konto'
}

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

export function Sales() {
  const settings = useSettings((s) => s.settings)
  const sales = useLiveQuery(() => db.sales.orderBy('soldAt').reverse().toArray(), [])
  const expenses = useLiveQuery(() => db.expenses.orderBy('incurredAt').reverse().toArray(), [])
  // Kolejność jak na stronie Konta — ta sama osoba wychodzi pod tą samą nazwą.
  const accounts = useLiveQuery(() => db.accounts.orderBy('createdAt').toArray(), [])
  const products = useLiveQuery(() => db.products.toArray(), [])

  const [chosenView, setView] = useState<string>('all') // 'all' = wspólna, accountId lub klucz osoby (Person.key)
  const [period, setPeriod] = useState<SalesPeriod>('all')
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Sale | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [expOpen, setExpOpen] = useState(false)
  const [editingExp, setEditingExp] = useState<Expense | null>(null)
  const [expIsNew, setExpIsNew] = useState(false) // nowy wpis → pokaż wczytywanie ze zrzutu
  // Surowe listy sprzedaży i kosztów są zwinięte przy każdym wejściu — na górze ma być
  // podsumowanie i ranking produktów, a pełną ewidencję rozwija się na żądanie.
  const [salesCollapsed, setSalesCollapsed] = useState(true)
  const [expensesCollapsed, setExpensesCollapsed] = useState(true)
  const [showAllTop, setShowAllTop] = useState(false)

  // Zakres liczony przy każdym renderze (karta otwarta przez północ / granicę miesiąca
  // nie może zostać na starym okresie); memo kluczujemy po granicach, nie po obiekcie.
  const range = periodRange(period, Date.now())
  const { from: rangeFrom, to: rangeTo } = range

  // Osoba z kilkoma kontami ma własny widok (suma jej kont); pozostałe konta jak dotąd.
  const persons = useMemo(() => people(accounts ?? []), [accounts])
  const viewPerson = persons.find((p) => p.key === chosenView && isShared(p))
  const viewAccount = accounts?.find((a) => a.id === chosenView)
  // Osoba rozdzielona albo konto usunięte (np. w innej karcie) → „Wspólna", nie pusty widok.
  const view = viewPerson || viewAccount ? chosenView : 'all'
  // Konta w widoku: jedno konto, wszystkie konta osoby albo (null) wszystko — „Wspólna".
  const viewIds = useMemo(
    () => (view === 'all' ? null : new Set(viewPerson ? viewPerson.accounts.map((a) => a.id) : [view])),
    [view, viewPerson],
  )

  const filtered = useMemo(() => {
    const list = (sales ?? []).filter((s) => inView(viewIds, s.accountId))
    return list.filter((s) => inRange(s.soldAt, { from: rangeFrom, to: rangeTo }))
  }, [sales, viewIds, rangeFrom, rangeTo])

  // Koszty promocji w tym samym widoku (konto + okres) — wg daty poniesienia.
  const filteredExpenses = useMemo(() => {
    const list = (expenses ?? []).filter((e) => inView(viewIds, e.accountId))
    return list.filter((e) => inRange(e.incurredAt, { from: rangeFrom, to: rangeTo }))
  }, [expenses, viewIds, rangeFrom, rangeTo])

  // Koszt magazynu liczymy NIEZALEŻNIE od okresu — to pieniądze zamrożone teraz,
  // nie przepływ z danego miesiąca. Filtrujemy tylko po koncie; stany bez konta
  // (z importu) liczą się wyłącznie w widoku „Wspólna".
  const filteredProducts = useMemo(
    () => (products ?? []).filter((p) => inView(viewIds, p.accountId)),
    [products, viewIds],
  )

  const stats = useMemo(
    () => aggregateProfit(filtered, filteredExpenses, filteredProducts),
    [filtered, filteredExpenses, filteredProducts],
  )
  const top = useMemo(() => topProducts(filtered), [filtered])
  // Limit działalności nierejestrowanej i ewidencja są na osobę: w widoku konta liczy się
  // cała osoba, do której konto należy (wszystkie jej konta, także zbanowane). Limit jest
  // kwartalny — niezależny od filtra okresu; w widoku „Wspólna" go nie ma.
  const quarterRev = useMemo(() => quarterRevenueByAccount(sales ?? [], Date.now()), [sales])
  const limitPerson = viewPerson ?? (viewAccount && persons.find((p) => p.key === personKey(viewAccount)))
  const accName = (id?: string) => accounts?.find((a) => a.id === id)?.name ?? '—'
  const currency = settings?.currency ?? 'PLN'

  // Konto nowego wpisu: konto z widoku; w widoku osoby jej domyślne albo pierwsze aktywne.
  const newEntryAccount = () => {
    if (viewAccount) return viewAccount.id
    const def = usableDefaultAccount(accounts, settings?.defaultAccountId)
    if (!viewPerson) return def
    return def && viewIds?.has(def) ? def : viewPerson.accounts.find((a) => !isBanned(a))?.id
  }

  const startNew = () => {
    setEditing({
      id: uid(),
      productName: '',
      accountId: newEntryAccount(),
      salePrice: 0,
      currency,
      quantity: 1,
      status: 'completed',
      soldAt: Date.now(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
    setOpen(true)
  }

  const startNewExpense = () => {
    setEditingExp({
      id: uid(),
      accountId: newEntryAccount(),
      kind: 'boost',
      description: 'Podbicie',
      amount: 0,
      currency,
      incurredAt: Date.now(),
      source: 'manual',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
    setExpIsNew(true)
    setExpOpen(true)
  }

  const exportCsv = () => {
    const rows = filtered.map((s) => {
      const p = profitOf(s)
      return {
        Data: dateShort(s.soldAt),
        Produkt: s.productName,
        Marka: s.brand ?? '',
        Konto: accName(s.accountId),
        'Cena jedn.': s.salePrice,
        Ilość: s.quantity,
        'Koszt zakupu jedn.': s.purchaseCost ?? 0,
        Wysyłka: s.shippingCost ?? 0,
        Prowizja: s.platformFee ?? 0,
        Inne: s.otherCosts ?? 0,
        Przychód: p.revenue,
        Zysk: p.profit,
        Status: SALE_STATUS_LABELS[s.status],
        Kupujący: s.buyer ?? '',
        Notatki: s.notes ?? '',
      }
    })
    const label = view === 'all' ? 'wspolna' : viewPerson ? viewPerson.name : accName(view)
    downloadText(`sprzedaz-${label}-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows))
    toast.success('Wyeksportowano CSV.')
  }

  // Uproszczona ewidencja sprzedaży (art. 109 ust. 1 ustawy o VAT) — prowadzi ją OSOBA,
  // więc ze wszystkich kont osoby z widoku (konto bez właściciela = osoba sama dla siebie).
  // Sumy narastające liczone ze wszystkich jej sprzedaży, wiersze zawężone do okresu.
  const exportRecord = () => {
    // Na telefonie nie ma podpowiedzi po najechaniu — zamiast wyszarzać, mówimy co zrobić.
    if (!limitPerson) return toast.info('Ewidencję prowadzi każda osoba osobno — wybierz osobę lub konto powyżej.')
    const ids = new Set(limitPerson.accounts.map((a) => a.id))
    const personSales = (sales ?? []).filter((s) => inView(ids, s.accountId))
    const rows = dailySalesRecord(personSales, range)
    if (rows.length === 0) return toast.error('Brak sprzedaży w tym okresie.')
    const zl = (n: number) => n.toFixed(2).replace('.', ',')
    const csv = toCsv(
      rows.map((r, i) => ({
        'Lp.': i + 1,
        'Data sprzedaży': r.date,
        'Kwota sprzedaży (zł)': zl(r.amount),
        'Narastająco od początku roku (zł)': zl(r.cumulativeYear),
      })),
    )
    downloadText(
      `ewidencja-sprzedazy-${safeFileName(limitPerson.name)}-${dateInputValue(Date.now())}.csv`,
      csv,
    )
    // Sprzedaż bez konta nie trafia do niczyjej ewidencji — nie przemilczamy tego.
    const unassigned = (sales ?? []).filter(
      (s) => !s.accountId && inRange(s.soldAt, { from: rangeFrom, to: rangeTo }),
    ).length
    if (unassigned > 0)
      toast.info(
        `${unassigned} ${pluralPl(
          unassigned,
          'sprzedaż nie ma konta i nie trafiła',
          'sprzedaże nie mają konta i nie trafiły',
          'sprzedaży nie ma konta i nie trafiło',
        )} do ewidencji — przypisz konto.`,
      )
    const n = limitPerson.accounts.length
    toast.success(
      isShared(limitPerson)
        ? `Wyeksportowano ewidencję: ${limitPerson.name} (${n} ${pluralPl(n, 'konto', 'konta', 'kont')}).`
        : 'Wyeksportowano ewidencję sprzedaży.',
    )
  }

  return (
    <div>
      <SectionTitle
        title="Ewidencja sprzedaży"
        right={
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={() => setImportOpen(true)} title="Import">
              <Upload size={16} /> <span className="btn-label">Import</span>
            </Button>
            <Button variant="ghost" onClick={exportCsv} disabled={filtered.length === 0} title="Eksport CSV">
              <Download size={16} /> <span className="btn-label">CSV</span>
            </Button>
            <Button
              variant="ghost"
              onClick={exportRecord}
              disabled={filtered.length === 0}
              title="Dzienna ewidencja sprzedaży (art. 109 ustawy o VAT)"
            >
              <BookOpen size={16} /> <span className="btn-label">Ewidencja</span>
            </Button>
            <Button onClick={startNew}>
              <Plus size={16} /> Dodaj sprzedaż
            </Button>
          </div>
        }
      />

      {/* Przełącznik widoku konta */}
      {/* Na telefonie: przełącznik kont na całą szerokość, a pod nim okres — równe krawędzie. */}
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="seg no-scrollbar max-w-full overflow-x-auto max-sm:w-full max-sm:[&>*]:flex-1 max-sm:[&>*]:justify-center">
          <ViewChip active={view === 'all'} onClick={() => setView('all')} label="Wspólna" />
          {/* Osoba z kilkoma kontami: najpierw jej widok, zaraz za nim jej konta. */}
          {persons.flatMap((p) => [
            isShared(p) && (
              <ViewChip
                key={p.key}
                active={view === p.key}
                onClick={() => setView(p.key)}
                label={p.name}
                icon={<Users size={13} />}
              />
            ),
            ...p.accounts.map((a) => (
              <ViewChip
                key={a.id}
                active={view === a.id}
                onClick={() => setView(a.id)}
                label={a.name}
                color={a.color}
              />
            )),
          ])}
        </div>
        <Select value={period} onChange={(e) => setPeriod(e.target.value as SalesPeriod)} className="bg-surface shadow-card sm:ml-auto sm:w-44">
          {(Object.keys(SALES_PERIOD_LABELS) as SalesPeriod[]).map((p) => (
            <option key={p} value={p}>
              {SALES_PERIOD_LABELS[p]}
            </option>
          ))}
        </Select>
      </div>

      {/* Statystyki */}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Przychód" value={money(stats.revenue, currency)} tone="brand">
          {limitPerson && (
            <QuarterLimitBar
              person={limitPerson}
              // W widoku konta, które należy do osoby, mówimy wprost, czyj to limit.
              showName={!viewPerson && isShared(limitPerson)}
              color={viewAccount?.color ?? limitPerson.accounts[0].color}
              revenue={limitPerson.accounts.reduce((sum, a) => sum + (quarterRev.get(a.id) ?? 0), 0)}
              limit={quarterLimit(Date.now())}
              currency={currency}
            />
          )}
        </StatCard>
        <StatCard
          label="Koszty"
          value={money(stats.costs, currency)}
          sub={stats.inventoryCost ? `w tym magazyn: ${money(stats.inventoryCost, currency)}` : undefined}
        />
        <StatCard label="Zysk" value={money(stats.profit, currency)} tone={stats.profit >= 0 ? 'good' : 'bad'} />
        <StatCard label="Marża" value={percent(stats.margin)} sub={`${filtered.length} transakcji`} />
      </div>

      {top.length > 0 && (
        <TopProducts
          items={showAllTop ? top.slice(0, 15) : top.slice(0, 5)}
          total={top.length}
          expanded={showAllTop}
          onToggle={() => setShowAllTop((v) => !v)}
          currency={currency}
        />
      )}

      {filtered.length === 0 ? (
        <EmptyState
          icon={<Wallet size={40} />}
          title="Brak sprzedaży w tym widoku"
          description="Oznacz produkt jako sprzedany w magazynie albo dodaj wpis ręcznie."
          action={
            <Button onClick={startNew}>
              <Plus size={16} /> Dodaj sprzedaż
            </Button>
          }
        />
      ) : (
        <SalesTable
          sales={filtered}
          accName={accName}
          collapsed={salesCollapsed}
          onToggle={() => setSalesCollapsed((v) => !v)}
          onEdit={(s) => {
            setEditing(s)
            setOpen(true)
          }}
        />
      )}

      <div className="mt-8">
        <SectionTitle
          title="Koszty promocji"
          right={
            <Button variant="ghost" onClick={startNewExpense}>
              <Plus size={16} /> Dodaj koszt
            </Button>
          }
        />
        {filteredExpenses.length === 0 ? (
          <p className="card px-4 py-6 text-center text-sm text-ink-400">
            Brak kosztów w tym widoku. Zaimportuj arkusz lub dodaj ręcznie.
          </p>
        ) : (
          <ExpensesTable
            expenses={filteredExpenses}
            accName={accName}
            collapsed={expensesCollapsed}
            onToggle={() => setExpensesCollapsed((v) => !v)}
            onEdit={(e) => {
              setEditingExp(e)
              setExpIsNew(false)
              setExpOpen(true)
            }}
          />
        )}
      </div>

      <SaleModal open={open} onClose={() => setOpen(false)} sale={editing} accounts={accounts ?? []} />
      <ExpenseModal open={expOpen} onClose={() => setExpOpen(false)} expense={editingExp} accounts={accounts ?? []} allowScreenshot={expIsNew} />
      <ImportSalesModal open={importOpen} onClose={() => setImportOpen(false)} />
    </div>
  )
}

/** Zwijana tabela sprzedaży z widoku (edycja otwiera SaleModal w stronie). */
function SalesTable({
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
function ExpensesTable({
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

/** Konto w widoku? `null` = widok „Wspólna" (wszystko, także wpisy bez konta). */
function inView(ids: Set<string> | null, accountId?: string): boolean {
  return !ids || (accountId != null && ids.has(accountId))
}

/** Osoba wpisana przy kilku kontach — ma własny widok i wspólny limit. */
function isShared(p: Person<unknown>): boolean {
  return p.named && p.accounts.length > 1
}

/** Ile przychodu w tym kwartale zostało osobie do limitu działalności nierejestrowanej. */
function QuarterLimitBar({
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

/** Ranking modeli: łączny zysk, sprzedane sztuki i rozmiary, które schodzą. */
function TopProducts({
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

function ViewChip({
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

function SaleModal({
  open,
  onClose,
  sale,
  accounts,
}: {
  open: boolean
  onClose: () => void
  sale: Sale | null
  accounts: { id: string; name: string; bannedAt?: number }[]
}) {
  const [form, setForm] = useState<Sale | null>(sale)
  useEffect(() => setForm(sale), [sale])
  if (!form) return null

  const set = <K extends keyof Sale>(k: K, v: Sale[K]) => setForm({ ...form, [k]: v })

  const save = async () => {
    if (!form.productName.trim()) return toast.error('Podaj nazwę produktu.')
    if (!form.salePrice || form.salePrice <= 0) return toast.error('Podaj cenę sprzedaży.')
    await putEntity('sales', form)
    let restocked = false
    if (sale && shouldRestockOnSave(sale.status, form.status, !!form.productId)) {
      restocked = await restockOnRefund(form.productId!) // helper gwarantuje productId
    }
    onClose()
    toast.success(
      restocked ? 'Zwrot zapisany — przedmiot wrócił do magazynu 📦' : 'Zapisano sprzedaż.',
    )
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Wpis sprzedaży"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Anuluj</Button>
          <Button onClick={save}>Zapisz</Button>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Produkt" className="sm:col-span-2">
          <TextInput value={form.productName} onChange={(e) => set('productName', e.target.value)} autoFocus />
        </Field>
        <Field label="Konto">
          <Select value={form.accountId ?? ''} onChange={(e) => set('accountId', e.target.value || undefined)}>
            <option value="">— brak —</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>{accountLabel(a)}</option>
            ))}
          </Select>
        </Field>
        <Field label={`Cena sprzedaży (${form.currency})`}>
          <NumberInput value={form.salePrice} onValueChange={(n) => set('salePrice', n ?? 0)} />
        </Field>
        <Field label="Koszt zakupu">
          <NumberInput value={form.purchaseCost} onValueChange={(n) => set('purchaseCost', n)} />
        </Field>
        <Field label="Data sprzedaży">
          <TextInput
            type="date"
            value={dateInputValue(form.soldAt)}
            onChange={(e) => set('soldAt', dateFromInput(e.target.value, form.soldAt))}
          />
        </Field>
        {/* Podpowiedź optymistyczna: sam restock i tak strzeże warunku 'sold'
            w restockOnRefund, więc dla ręcznie przeniesionego przedmiotu efekt
            może nie nastąpić mimo podpowiedzi (rzadki przypadek). */}
        <Field
          label="Status"
          hint={
            form.status === 'returned' && form.productId && sale?.status !== 'returned'
              ? 'Po zapisaniu przedmiot wróci do magazynu.'
              : undefined
          }
        >
          <Select value={form.status} onChange={(e) => set('status', e.target.value as SaleStatus)}>
            {Object.entries(SALE_STATUS_LABELS).map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </Select>
        </Field>
        {/* Rzadko używane — zwinięte, ale nagłówek pokazuje, co jest wypełnione. */}
        <MoreFields filled={saleExtras(form)} className="sm:col-span-2">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Marka">
              <TextInput value={form.brand ?? ''} onChange={(e) => set('brand', e.target.value)} />
            </Field>
            <Field label="Ilość">
              <NumberInput integer value={form.quantity} onValueChange={(n) => set('quantity', Math.max(1, n ?? 1))} />
            </Field>
            <Field label="Koszt wysyłki (Twój)">
              <NumberInput value={form.shippingCost} onValueChange={(n) => set('shippingCost', n)} />
            </Field>
            <Field label="Prowizja / opłaty">
              <NumberInput value={form.platformFee} onValueChange={(n) => set('platformFee', n)} />
            </Field>
            <Field label="Inne koszty">
              <NumberInput value={form.otherCosts} onValueChange={(n) => set('otherCosts', n)} />
            </Field>
            <Field label="Kupujący">
              <TextInput value={form.buyer ?? ''} onChange={(e) => set('buyer', e.target.value)} />
            </Field>
            <Field label="Notatki" className="sm:col-span-2">
              <TextArea rows={2} value={form.notes ?? ''} onChange={(e) => set('notes', e.target.value)} />
            </Field>
          </div>
        </MoreFields>
      </div>
    </Modal>
  )
}

/** Etykiety flag „sprawdź odczyt" (kolejność = priorytet wyświetlania). */
const PROMO_FLAG_LABELS: Record<keyof PromotionFlags, string> = {
  unknownType: 'nie rozpoznano rodzaju — wybierz ręcznie',
  noAmount: 'nie odczytano kwoty — wpisz ręcznie',
  labelAmountMismatch: 'sprawdź rodzaj i kwotę',
  amountOutOfRange: 'kwota nietypowa',
  nonPln: 'waluta inna niż zł — sprawdź kwotę',
  durationOdd: 'nietypowy czas trwania — pominięto',
  lowConfidence: 'niepewny odczyt',
}

function ExpenseModal({
  open,
  onClose,
  expense,
  accounts,
  allowScreenshot,
}: {
  open: boolean
  onClose: () => void
  expense: Expense | null
  accounts: { id: string; name: string; bannedAt?: number }[]
  allowScreenshot: boolean
}) {
  const [form, setForm] = useState<Expense | null>(expense)
  const [shotFile, setShotFile] = useState<File | null>(null) // zrzut do zapisania przy zapisie kosztu
  const [shotUrl, setShotUrl] = useState<string | null>(null) // podgląd (obiekt URL)
  const [flags, setFlags] = useState<PromotionFlags | null>(null)
  const [busy, setBusy] = useState(false)
  const urlRef = useRef<string | null>(null)

  // Ustawia podgląd zwalniając poprzedni obiekt URL (zapobiega wyciekom pamięci).
  const setPreview = (url: string | null) => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    urlRef.current = url
    setShotUrl(url)
  }

  // Reset stanu pomocniczego, gdy zmienia się edytowany koszt.
  useEffect(() => {
    setForm(expense)
    setShotFile(null)
    setFlags(null)
    setPreview(null)
  }, [expense])

  // Podgląd wcześniej zapisanego zrzutu (tryb edycji) — leniwie z IndexedDB/R2.
  // Zależność od `open` sprawia, że zamknięcie przed rozwiązaniem (wolne R2) unieważnia
  // odczyt (cleanup → alive=false), więc nie tworzymy obiektu URL do zamkniętego modala.
  useEffect(() => {
    let alive = true
    if (open && expense?.screenshotImageId) {
      getImageBlob(expense.screenshotImageId).then((b) => {
        if (alive && b && !urlRef.current) setPreview(URL.createObjectURL(b))
      })
    }
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, expense?.screenshotImageId])

  // Zwolnij obiekt URL podglądu przy odmontowaniu.
  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    },
    [],
  )

  // Zwolnij podgląd po zamknięciu modala — Modal odmontowuje dzieci, ale ten komponent trwa
  // (renderowany bezwarunkowo na stronie), więc sprzątanie na unmount tu nie wystarcza.
  useEffect(() => {
    if (!open) setPreview(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (!form) return null
  const set = <K extends keyof Expense>(k: K, v: Expense[K]) => setForm({ ...form, [k]: v })

  // Wynik odczytu ze zrzutu → wstrzyknij do formularza (człowiek sprawdza i zapisuje).
  const onRead = ({ draft, flags: f, file }: PromotionReadResult) => {
    setForm((prev) => {
      if (!prev) return prev
      // Nie nadpisuj opisu wpisanego ręcznie — etykietą rodzaju zastępujemy tylko pusty/domyślny.
      const keepDescription = prev.description.trim() && !Object.values(EXPENSE_KIND_LABELS).includes(prev.description)
      return {
        ...prev,
        kind: draft.kind,
        amount: draft.amount ?? prev.amount,
        // Pokaż dokładnie to, co zostanie zapisane (flaga durationOdd osobno ostrzega o nietypowym odczycie).
        durationDays: normalizeDuration(draft.kind, draft.durationDays),
        currency: 'PLN', // Vinted PL rozlicza w zł; obca waluta → flaga nonPln do sprawdzenia
        description: keepDescription ? prev.description : EXPENSE_KIND_LABELS[draft.kind],
        source: 'screenshot',
        ocrConfidence: draft.confidence,
        screenshotImageId: undefined, // obraz zapiszemy dopiero przy zapisie kosztu
      }
    })
    setShotFile(file)
    setPreview(URL.createObjectURL(file))
    setFlags(f)
    toast.success(f.unknownType || f.noAmount ? 'Nie rozpoznano w pełni — uzupełnij ręcznie.' : 'Odczytano. Sprawdź dane przed zapisem.')
  }

  const save = async () => {
    if (!form.description.trim()) return toast.error('Podaj opis kosztu.')
    if (!form.amount || form.amount <= 0) return toast.error('Podaj kwotę.')
    setBusy(true)
    try {
      // Egzekwuj regułę czasu trwania w jednym miejscu (np. po ręcznej zmianie rodzaju na „Inne").
      let toSave: Expense = { ...form, durationDays: normalizeDuration(form.kind, form.durationDays) }
      // Zrzut zapisujemy jako obraz-dowód dopiero teraz — przy anulowaniu nie zostaje sierota.
      if (shotFile && !toSave.screenshotImageId) {
        try {
          const img = await addImageFromFile(shotFile, 'reference')
          toSave = { ...toSave, screenshotImageId: img.id }
        } catch {
          // Obraz to tylko dowód — gdy zapis się nie uda, i tak zapisujemy sam koszt.
        }
      }
      await putEntity('expenses', toSave)
      onClose()
      toast.success('Zapisano koszt.')
    } finally {
      setBusy(false)
    }
  }

  // Podczas zapisu (addImageFromFile/putEntity nie są przerywalne) blokujemy zamknięcie,
  // żeby „Anuluj"/Esc/tło nie sugerowały anulowania, które i tak dokończy zapis w tle.
  const requestClose = () => {
    if (!busy) onClose()
  }

  const activeFlags = flags ? (Object.keys(PROMO_FLAG_LABELS) as (keyof PromotionFlags)[]).filter((k) => flags[k]) : []

  return (
    <Modal
      open={open}
      onClose={requestClose}
      size="lg"
      title="Koszt promocji"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={requestClose} disabled={busy}>Anuluj</Button>
          <Button onClick={save} disabled={busy}>
            {busy ? <Loader2 size={16} className="animate-spin-slow" /> : 'Zapisz'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {allowScreenshot && <PromotionScreenshotField onResult={onRead} disabled={busy} />}

        {shotUrl && (
          <div className="flex gap-3 rounded-xl bg-ink-50 p-3 ring-1 ring-ink-100 dark:bg-ink-900/40 dark:ring-ink-800">
            <img src={shotUrl} alt="Zrzut ekranu" className="h-20 w-20 shrink-0 rounded-lg object-cover ring-1 ring-ink-100" />
            <div className="min-w-0 space-y-1.5">
              <p className="text-xs text-ink-500">{flags ? 'Sprawdź odczyt przed zapisem.' : 'Zrzut ekranu (dowód).'}</p>
              {activeFlags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {activeFlags.map((k) => (
                    <span
                      key={k}
                      className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
                    >
                      {PROMO_FLAG_LABELS[k]}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Opis" className="sm:col-span-2">
            <TextInput value={form.description} onChange={(e) => set('description', e.target.value)} autoFocus />
          </Field>
          <Field label="Rodzaj">
            <Select value={form.kind} onChange={(e) => set('kind', e.target.value as Expense['kind'])}>
              {Object.entries(EXPENSE_KIND_LABELS).map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </Select>
          </Field>
          <Field label={`Kwota (${form.currency})`}>
            <NumberInput value={form.amount} onValueChange={(n) => set('amount', n ?? 0)} />
          </Field>
          {form.kind !== 'other' && (
            <Field label="Czas trwania">
              <Select
                value={form.durationDays ?? ''}
                onChange={(e) => set('durationDays', e.target.value ? Number(e.target.value) : undefined)}
              >
                <option value="">— nie podano —</option>
                {PROMO_DURATIONS.map((d) => (
                  <option key={d} value={d}>{d} dni</option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Konto">
            <Select value={form.accountId ?? ''} onChange={(e) => set('accountId', e.target.value || undefined)}>
              <option value="">— brak —</option>
              {accounts.map((a) => (<option key={a.id} value={a.id}>{accountLabel(a)}</option>))}
            </Select>
          </Field>
          <Field label="Data">
            <TextInput type="date" value={dateInputValue(form.incurredAt)} onChange={(e) => set('incurredAt', dateFromInput(e.target.value, form.incurredAt))} />
          </Field>
          <Field label="Notatki" className="sm:col-span-2">
            <TextArea rows={2} value={form.notes ?? ''} onChange={(e) => set('notes', e.target.value)} />
          </Field>
        </div>
      </div>
    </Modal>
  )
}

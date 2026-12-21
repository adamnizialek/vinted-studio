import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { BookOpen, Download, Plus, Upload, Users, Wallet } from 'lucide-react'
import { db } from '@/db/db'
import type { Expense, Sale } from '@/db/types'
import { uid } from '@/lib/id'
import { useSettings } from '@/state/settings'
import { toast } from '@/state/toast'
import { SALE_STATUS_LABELS } from '@/lib/constants'
import { inView, isBanned, isShared, people, personKey, usableDefaultAccount } from '@/lib/accounts'
import { aggregateProfit, dateInputValue, dateShort, money, percent, pluralPl, profitOf } from '@/lib/format'
import { toCsv, downloadText } from '@/lib/csv'
import {
  SALES_PERIOD_LABELS,
  dailySalesRecord,
  inRange,
  periodRange,
  quarterLimit,
  quarterRevenueByAccount,
  type SalesPeriod,
} from '@/lib/salesRecord'
import { topProducts } from '@/lib/topProducts'
import { Button, EmptyState, Select, StatCard, SectionTitle } from '@/components/ui'
import { ImportSalesModal } from '@/components/ImportSalesModal'
import { SaleModal } from '@/components/sales/SaleModal'
import { ExpenseModal } from '@/components/sales/ExpenseModal'
import { ExpensesTable, SalesTable } from '@/components/sales/SalesTables'
import { QuarterLimitBar } from '@/components/sales/QuarterLimitBar'
import { TopProducts } from '@/components/sales/TopProducts'
import { ViewChip } from '@/components/sales/ViewChip'

/** Nazwa konta w nazwie pliku — bez znaków niedozwolonych w systemach plików. */
function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'konto'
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

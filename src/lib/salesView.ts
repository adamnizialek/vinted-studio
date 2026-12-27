import { useMemo } from 'react'
import type { Account, Expense, Product, ProfitBreakdown, Sale } from '@/db/types'
import { inView, isShared, people, personKey, type Person } from '@/lib/accounts'
import { aggregateProfit } from '@/lib/format'
import { inRange, quarterRevenueByAccount } from '@/lib/salesRecord'
import { topProducts, type TopProduct } from '@/lib/topProducts'

export interface SalesViewInput {
  sales: Sale[]
  expenses: Expense[]
  products: Product[]
  /** Kolejność jak na stronie Konta — ta sama osoba wychodzi pod tą samą nazwą. */
  accounts: Account[]
  /** 'all' = wspólna, accountId lub klucz osoby (Person.key). */
  chosenView: string
  range: { from?: number; to?: number }
  now: number
}

export interface SalesView {
  persons: Person<Account>[]
  /** Widok faktycznie pokazany: wybrany albo 'all', gdy wybranego już nie ma. */
  view: string
  viewPerson: Person<Account> | undefined
  viewAccount: Account | undefined
  /** Konta w widoku: jedno konto, wszystkie konta osoby albo (null) wszystko — „Wspólna". */
  viewIds: Set<string> | null
  filtered: Sale[]
  filteredExpenses: Expense[]
  filteredProducts: Product[]
  stats: ProfitBreakdown
  top: TopProduct[]
  /** Osoba, której limit kwartalny i ewidencję pokazujemy (brak w widoku „Wspólna"). */
  limitPerson: Person<Account> | undefined
  /** Przychód osoby z `limitPerson` w bieżącym kwartale (0 bez osoby). */
  limitRevenue: number
}

/** Wszystko, co strona Sprzedaż pokazuje dla wybranego widoku i okresu. Czyste — bez Dexie/Reacta. */
export function salesView({ sales, expenses, products, accounts, chosenView, range, now }: SalesViewInput): SalesView {
  // Osoba z kilkoma kontami ma własny widok (suma jej kont); pozostałe konta jak dotąd.
  const persons = people(accounts)
  const viewPerson = persons.find((p) => p.key === chosenView && isShared(p))
  const viewAccount = accounts.find((a) => a.id === chosenView)
  // Osoba rozdzielona albo konto usunięte (np. w innej karcie) → „Wspólna", nie pusty widok.
  const view = viewPerson || viewAccount ? chosenView : 'all'
  const viewIds = view === 'all' ? null : new Set(viewPerson ? viewPerson.accounts.map((a) => a.id) : [view])

  const filtered = sales.filter((s) => inView(viewIds, s.accountId)).filter((s) => inRange(s.soldAt, range))
  // Koszty promocji w tym samym widoku (konto + okres) — wg daty poniesienia.
  const filteredExpenses = expenses
    .filter((e) => inView(viewIds, e.accountId))
    .filter((e) => inRange(e.incurredAt, range))
  // Koszt magazynu liczymy NIEZALEŻNIE od okresu — to pieniądze zamrożone teraz,
  // nie przepływ z danego miesiąca. Filtrujemy tylko po koncie; stany bez konta
  // (z importu) liczą się wyłącznie w widoku „Wspólna".
  const filteredProducts = products.filter((p) => inView(viewIds, p.accountId))

  // Limit działalności nierejestrowanej i ewidencja są na osobę: w widoku konta liczy się
  // cała osoba, do której konto należy (wszystkie jej konta, także zbanowane). Limit jest
  // kwartalny — niezależny od filtra okresu; w widoku „Wspólna" go nie ma.
  const limitPerson = viewPerson ?? (viewAccount && persons.find((p) => p.key === personKey(viewAccount)))
  const quarterRev = quarterRevenueByAccount(sales, now)
  const limitRevenue = limitPerson
    ? limitPerson.accounts.reduce((sum, a) => sum + (quarterRev.get(a.id) ?? 0), 0)
    : 0

  return {
    persons,
    view,
    viewPerson,
    viewAccount,
    viewIds,
    filtered,
    filteredExpenses,
    filteredProducts,
    stats: aggregateProfit(filtered, filteredExpenses, filteredProducts),
    top: topProducts(filtered),
    limitPerson,
    limitRevenue,
  }
}

/**
 * `salesView` dla strony: listy z useLiveQuery mogą być jeszcze `undefined`. Zakres jest
 * liczony przy każdym renderze, więc memo kluczujemy po jego granicach, nie po obiekcie.
 */
export function useSalesView(input: {
  sales: Sale[] | undefined
  expenses: Expense[] | undefined
  products: Product[] | undefined
  accounts: Account[] | undefined
  chosenView: string
  range: { from?: number; to?: number }
}): SalesView {
  const { sales, expenses, products, accounts, chosenView } = input
  const { from, to } = input.range
  return useMemo(
    () =>
      salesView({
        sales: sales ?? [],
        expenses: expenses ?? [],
        products: products ?? [],
        accounts: accounts ?? [],
        chosenView,
        range: { from, to },
        now: Date.now(),
      }),
    [sales, expenses, products, accounts, chosenView, from, to],
  )
}

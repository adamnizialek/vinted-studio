// Eksporty strony Sprzedaż (CSV sprzedaży, uproszczona ewidencja) i wybór konta nowego
// wpisu. Czyste funkcje (bez Dexie/React) — strona dokłada tylko toasty i pobieranie.
import type { Account, ID, Sale } from '@/db/types'
import { SALE_STATUS_LABELS } from '@/lib/constants'
import { dateShort, profitOf } from '@/lib/format'
import { inView, isBanned, usableDefaultAccount, type Person } from '@/lib/accounts'
import { dailySalesRecord, inRange, type SalesRecordRow } from '@/lib/salesRecord'

/** Nazwa konta w nazwie pliku — bez znaków niedozwolonych w systemach plików. */
export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'konto'
}

/** Wiersze eksportu CSV sprzedaży (kolumny i kolejność jak w pliku). */
export function salesCsvRows(sales: Sale[], accName: (id?: string) => string) {
  return sales.map((s) => {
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
}

/**
 * Uproszczona ewidencja sprzedaży (art. 109 ust. 1 ustawy o VAT) jednej osoby: ze wszystkich
 * jej kont, sumy narastające ze wszystkich sprzedaży, wiersze zawężone do `range`.
 */
export function personSalesRecord(
  sales: Sale[],
  personAccounts: Pick<Account, 'id'>[],
  range: { from?: number; to?: number },
): SalesRecordRow[] {
  const ids = new Set(personAccounts.map((a) => a.id))
  const personSales = sales.filter((s) => inView(ids, s.accountId))
  return dailySalesRecord(personSales, range)
}

/** Kwota w złotych jak w ewidencji: dwa miejsca po przecinku, przecinek dziesiętny. */
const zl = (n: number) => n.toFixed(2).replace('.', ',')

/** Wiersze pliku CSV ewidencji (kolumny i kolejność jak w pliku). */
export function recordCsvRows(rows: SalesRecordRow[]) {
  return rows.map((r, i) => ({
    'Lp.': i + 1,
    'Data sprzedaży': r.date,
    'Kwota sprzedaży (zł)': zl(r.amount),
    'Narastająco od początku roku (zł)': zl(r.cumulativeYear),
  }))
}

/** Sprzedaże bez konta w okresie — nie trafiają do niczyjej ewidencji. */
export function unassignedSalesCount(sales: Sale[], range: { from?: number; to?: number }): number {
  return sales.filter((s) => !s.accountId && inRange(s.soldAt, range)).length
}

/** Konto nowego wpisu: konto z widoku; w widoku osoby jej domyślne albo pierwsze aktywne. */
export function defaultEntryAccount({
  viewAccount,
  viewPerson,
  viewIds,
  accounts,
  defaultAccountId,
}: {
  viewAccount: Pick<Account, 'id'> | undefined
  viewPerson: Person<Pick<Account, 'id' | 'bannedAt'>> | undefined
  viewIds: Set<string> | null
  accounts: Pick<Account, 'id' | 'bannedAt'>[] | undefined
  defaultAccountId: ID | undefined
}): ID | undefined {
  if (viewAccount) return viewAccount.id
  const def = usableDefaultAccount(accounts, defaultAccountId)
  if (!viewPerson) return def
  return def && viewIds?.has(def) ? def : viewPerson.accounts.find((a) => !isBanned(a))?.id
}

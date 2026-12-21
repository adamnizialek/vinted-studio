import type { Expense, Product, Sale } from './types'
import { DEFAULT_CONDITION } from '@/lib/constants'
import { uid } from '@/lib/id'
import {
  saleImportKey,
  dedupKeyed,
  expenseImportKey,
  type DraftSale,
  type DraftExpense,
  type KeyedDraft,
} from '@/lib/salesImport'
import {
  draftImportKey,
  dedupKeyedStock,
  type ResolvedStockDraft,
  type KeyedStockDraft,
} from '@/lib/stockImport'
import { db } from './schema'

/**
 * Importuje wiersze sprzedaży do wybranego konta. Liczy klucze treści, odrzuca duplikaty
 * względem wcześniej zaimportowanych wierszy (różnica multizbiorów) i wstawia resztę.
 */
export async function importSales(
  drafts: DraftSale[],
  accountId: string,
): Promise<{ inserted: number; skippedDuplicates: number }> {
  return db.transaction('rw', db.sales, db.outbox, async () => {
    const existing = await db.sales.where('accountId').equals(accountId).toArray()
    const counts = new Map<string, number>()
    for (const s of existing) {
      if (s.importKey) counts.set(s.importKey, (counts.get(s.importKey) ?? 0) + 1)
    }

    const keyed: KeyedDraft[] = drafts.map((d) => ({
      key: saleImportKey(accountId, d.soldAt, d.productName, d.salePrice, d.purchaseCost),
      draft: d,
    }))
    const { toInsert, skipped } = dedupKeyed(counts, keyed)

    const now = Date.now()
    const sales: Sale[] = toInsert.map(({ key, draft }) => ({
      id: uid(),
      productName: draft.productName,
      accountId,
      salePrice: draft.salePrice,
      currency: 'PLN',
      quantity: 1,
      status: draft.status,
      purchaseCost: draft.purchaseCost,
      soldAt: draft.soldAt,
      createdAt: now,
      updatedAt: now,
      importKey: key,
    }))

    if (sales.length) {
      await db.sales.bulkAdd(sales)
      // Zakolejkuj do synchronizacji, by zaimportowane wiersze trafily do chmury.
      await db.outbox.bulkPut(
        sales.map((s) => ({ table: 'sales' as const, id: s.id, deleted: 0 as const, updatedAt: now })),
      )
    }
    return { inserted: sales.length, skippedDuplicates: skipped }
  })
}

/**
 * Importuje koszty promocji do wybranego konta. Idempotentny względem wcześniej
 * zaimportowanych kosztów (różnica multizbiorów po `importKey`). Pomija szkice bez daty.
 */
export async function importExpenses(
  drafts: DraftExpense[],
  accountId: string,
): Promise<{ inserted: number; skippedDuplicates: number }> {
  return db.transaction('rw', db.expenses, db.outbox, async () => {
    const existing = await db.expenses.where('accountId').equals(accountId).toArray()
    const counts = new Map<string, number>()
    for (const e of existing) {
      if (e.importKey) counts.set(e.importKey, (counts.get(e.importKey) ?? 0) + 1)
    }

    const keyed = drafts
      .filter((d) => d.incurredAt !== null)
      .map((d) => ({
        key: expenseImportKey(accountId, d.incurredAt, d.kind, d.description, d.amount),
        draft: d,
      }))

    const { toInsert, skipped } = dedupKeyed(counts, keyed)

    const now = Date.now()
    const expenses: Expense[] = toInsert.map(({ key, draft }) => ({
      id: uid(),
      accountId,
      kind: draft.kind,
      description: draft.description,
      amount: draft.amount,
      currency: 'PLN',
      incurredAt: draft.incurredAt as number,
      createdAt: now,
      updatedAt: now,
      importKey: key,
    }))

    if (expenses.length) {
      await db.expenses.bulkAdd(expenses)
      await db.outbox.bulkPut(
        expenses.map((e) => ({ table: 'expenses' as const, id: e.id, deleted: 0 as const, updatedAt: now })),
      )
    }
    return { inserted: expenses.length, skippedDuplicates: skipped }
  })
}

/**
 * Importuje NIESPRZEDANE przedmioty do magazynu (tabela `products`) jako `in_stock`.
 * Konto bierze z auto-dopasowania / recenzji (może być puste). Deduplikacja multizbiorów
 * względem wcześniej zaimportowanych przedmiotów (po `importKey`) czyni ponowny import idempotentnym.
 */
export async function importStock(
  drafts: ResolvedStockDraft[],
): Promise<{ inserted: number; skippedDuplicates: number }> {
  return db.transaction('rw', db.products, db.outbox, async () => {
    const existing = await db.products.toArray()
    const counts = new Map<string, number>()
    for (const p of existing) {
      if (p.importKey) counts.set(p.importKey, (counts.get(p.importKey) ?? 0) + 1)
    }

    const keyed: KeyedStockDraft[] = drafts.map((d) => ({
      key: draftImportKey(d),
      draft: d,
    }))
    const { toInsert, skipped } = dedupKeyedStock(counts, keyed)

    const now = Date.now()
    const products: Product[] = toInsert.map(({ key, draft }) => ({
      id: uid(),
      name: draft.name,
      // Wzbogacenie ze zrzutu ekranu (vision) — opcjonalne; import z CSV ich nie ustawia.
      brand: draft.brand,
      color: draft.color,
      sizeLabel: draft.sizeLabel,
      condition: DEFAULT_CONDITION,
      purchasePrice: draft.purchaseCost,
      currency: 'PLN',
      quantity: 1,
      status: 'in_stock',
      accountId: draft.accountId,
      photoIds: [],
      generatedPhotoIds: [],
      descriptions: [],
      tags: [],
      importKey: key,
      createdAt: now,
      updatedAt: now,
    }))

    if (products.length) {
      await db.products.bulkAdd(products)
      await db.outbox.bulkPut(
        products.map((p) => ({ table: 'products' as const, id: p.id, deleted: 0 as const, updatedAt: now })),
      )
    }
    return { inserted: products.length, skippedDuplicates: skipped }
  })
}

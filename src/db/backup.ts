import { type Table } from 'dexie'
import type {
  Account,
  AiModel,
  AppSettings,
  Design,
  Expense,
  ImageRecord,
  Product,
  Sale,
} from './types'
import { type SyncTable } from '@/sync/core'
import { ORDER_IMPORT_PREFIX } from '@/lib/orderStock'
import { db, SCHEMA_VERSION } from './schema'
import { getSettings } from './settings'
import { stageDelete } from './writes'

// ---------------------------------------------------------------------------
// Eksport / import / czyszczenie
// ---------------------------------------------------------------------------

/** Pełny eksport bazy do obiektu JSON (obrazy jako data URL). */
export async function exportAll() {
  const [products, designs, models, accounts, sales, expenses, settings, images] = await Promise.all([
    db.products.toArray(),
    db.designs.toArray(),
    db.models.toArray(),
    db.accounts.toArray(),
    db.sales.toArray(),
    db.expenses.toArray(),
    getSettings(),
    db.images.toArray(),
  ])

  // Konwersja blobów na data URL, by JSON był samowystarczalny.
  const imagesSerialized = await Promise.all(
    images.map(async (img) => ({
      ...img,
      blob: undefined,
      dataUrl: img.blob ? await blobToDataUrl(img.blob) : null,
    })),
  )

  return {
    app: 'vinted-studio',
    schemaVersion: SCHEMA_VERSION,
    exportedAt: Date.now(),
    products,
    designs,
    models,
    accounts,
    sales,
    expenses,
    settings: { ...settings, geminiApiKey: '' }, // klucz API NIE jest eksportowany
    images: imagesSerialized,
  }
}

/** Wiersz z pliku kopii — starsze kopie (sprzed v2) mogą nie mieć `updatedAt`. */
type BackupRow<T> = Omit<T, 'updatedAt'> & { updatedAt?: number }

/** Obraz w pliku kopii: blob zserializowany jako data URL (`exportAll`). */
type BackupImage = BackupRow<ImageRecord> & { dataUrl?: string | null }

/**
 * Kształt pliku kopii zapasowej (wynik `exportAll`). Kolekcje są opcjonalne — brakująca
 * oznacza „nic do zaimportowania", tak jak w starszych kopiach bez np. `designs`/`expenses`.
 */
export interface BackupFile {
  app: 'vinted-studio'
  schemaVersion?: number
  exportedAt?: number
  products?: BackupRow<Product>[]
  designs?: BackupRow<Design>[]
  models?: BackupRow<AiModel>[]
  accounts?: BackupRow<Account>[]
  sales?: BackupRow<Sale>[]
  expenses?: BackupRow<Expense>[]
  settings?: Partial<AppSettings>
  images?: BackupImage[]
}

/** Jedyna walidacja pliku: znacznik aplikacji. Reszta jest przyjmowana tak, jak przyszła. */
function isBackupFile(data: unknown): data is BackupFile {
  return !!data && (data as { app?: unknown }).app === 'vinted-studio'
}

function withUpdatedAt<T extends { createdAt?: number; updatedAt?: number }>(
  r: T,
): T & { updatedAt: number } {
  return (r.updatedAt != null ? r : { ...r, updatedAt: r.createdAt ?? Date.now() }) as T & {
    updatedAt: number
  }
}

/** Import/odtworzenie z obiektu JSON (z exportAll). Scala dane po id i kolejkuje do synchronizacji. */
export async function importAll(data: unknown): Promise<void> {
  if (!isBackupFile(data))
    throw new Error('Nieprawidłowy plik kopii zapasowej.')

  const images: ImageRecord[] = await Promise.all(
    (data.images ?? []).map(async (img) => {
      const blob =
        img.dataUrl != null ? await (await fetch(img.dataUrl)).blob() : img.blob
      const { dataUrl, ...rest } = img
      void dataUrl
      return withUpdatedAt({ ...rest, blob })
    }),
  )

  const products = (data.products ?? []).map(withUpdatedAt)
  const designs = (data.designs ?? []).map(withUpdatedAt)
  const models = (data.models ?? []).map(withUpdatedAt)
  const accounts = (data.accounts ?? []).map(withUpdatedAt)
  const sales = (data.sales ?? []).map(withUpdatedAt)
  const expenses = (data.expenses ?? []).map(withUpdatedAt)

  await db.transaction(
    'rw',
    [db.products, db.designs, db.models, db.accounts, db.sales, db.expenses, db.images, db.settings, db.outbox],
    async () => {
      const queue = (table: SyncTable, rows: { id: string; updatedAt: number }[]) =>
        Promise.all(
          rows.map((r) =>
            db.outbox.put({ table, id: r.id, deleted: 0, updatedAt: r.updatedAt }),
          ),
        )

      if (products.length) {
        await db.products.bulkPut(products)
        await queue('products', products)
      }
      if (designs.length) {
        await db.designs.bulkPut(designs)
        await queue('designs', designs)
      }
      if (models.length) {
        await db.models.bulkPut(models)
        await queue('models', models)
      }
      if (accounts.length) {
        await db.accounts.bulkPut(accounts)
        await queue('accounts', accounts)
      }
      if (sales.length) {
        await db.sales.bulkPut(sales)
        await queue('sales', sales)
      }
      if (expenses.length) {
        await db.expenses.bulkPut(expenses)
        await queue('expenses', expenses)
      }
      if (images.length) {
        await db.images.bulkPut(images)
        await queue('images', images as { id: string; updatedAt: number }[])
      }
      if (data.settings) {
        const current = await getSettings()
        // Klucz API urządzenia ma pierwszeństwo: cudzy plik kopii nie może po cichu podmienić
        // klucza (zdjęcia i prompty szłyby przez cudzy projekt Google). Klucz z pliku (stare
        // kopie go zawierały) bierzemy tylko na urządzeniu bez klucza.
        const apiKey = current.geminiApiKey || data.settings.geminiApiKey || ''
        const next: AppSettings = {
          ...current,
          ...data.settings,
          geminiApiKey: apiKey,
          id: 'app',
          updatedAt: Date.now(),
        }
        await db.settings.put(next)
        await db.outbox.put({
          table: 'settings',
          id: 'app',
          deleted: 0,
          updatedAt: next.updatedAt,
        })
      }
    },
  )
}

/**
 * Czyści wszystkie dane (bez ustawień) i propaguje usunięcie przez tombstone'y,
 * tak by "wyczyść wszystko" objęło również chmurę i pozostałe urządzenia.
 */
export async function clearAllData(): Promise<void> {
  const now = Date.now()
  await db.transaction(
    'rw',
    [db.products, db.designs, db.models, db.accounts, db.sales, db.expenses, db.images, db.outbox],
    async () => {
      const tombstoneAll = async (table: SyncTable, tbl: Table<{ id: string }, string>) => {
        const ids = await tbl.toCollection().primaryKeys()
        await tbl.clear()
        await Promise.all(
          (ids as string[]).map((id) =>
            db.outbox.put({ table, id, deleted: 1, updatedAt: now }),
          ),
        )
      }
      await tombstoneAll('products', db.products as Table<{ id: string }, string>)
      await tombstoneAll('designs', db.designs as Table<{ id: string }, string>)
      await tombstoneAll('models', db.models as Table<{ id: string }, string>)
      await tombstoneAll('accounts', db.accounts as Table<{ id: string }, string>)
      await tombstoneAll('sales', db.sales as Table<{ id: string }, string>)
      await tombstoneAll('expenses', db.expenses as Table<{ id: string }, string>)
      await tombstoneAll('images', db.images as Table<{ id: string }, string>)
    },
  )
}

/** Przedmiot z importu, którego usunięcie jest bezpieczne (brak własnej pracy: zdjęć).
 *  Sztuki z dostarczonych zamówień (scripts/stock.ts, klucz `aliexpress:…`) to prawdziwy towar
 *  z kosztem zakupu, nie próbny import: „Wyczyść zaimportowane” ich nie rusza. */
export const isImportedProduct = (p: Product) =>
  p.importKey != null &&
  !p.importKey.startsWith(ORDER_IMPORT_PREFIX) &&
  (p.photoIds?.length ?? 0) === 0 &&
  (p.generatedPhotoIds?.length ?? 0) === 0

/** Liczy wiersze pochodzące z importu (z `importKey`), które usunąłby `clearImportedData`. */
export async function countImportedData(): Promise<{ sales: number; expenses: number; products: number }> {
  const [sales, expenses, products] = await Promise.all([
    db.sales.filter((s) => s.importKey != null).count(),
    db.expenses.filter((e) => e.importKey != null).count(),
    db.products.filter(isImportedProduct).count(),
  ])
  return { sales, expenses, products }
}

/**
 * Usuwa WYŁĄCZNIE dane pochodzące z importu CSV/XLSX (z `importKey`): sprzedaże, koszty
 * promocji oraz przedmioty z magazynu BEZ zdjęć. Ręczne wpisy, konta, ustawienia i produkty,
 * nad którymi pracowano w Studio (mają zdjęcia), zostają nietknięte. Propaguje usunięcia przez
 * tombstone'y (jak `clearAllData`), więc czyszczenie obejmuje też chmurę i pozostałe urządzenia.
 */
export async function clearImportedData(): Promise<{ sales: number; expenses: number; products: number }> {
  const now = Date.now()
  return db.transaction('rw', [db.sales, db.expenses, db.products, db.outbox], async () => {
    const sales = await db.sales.filter((s) => s.importKey != null).toArray()
    const expenses = await db.expenses.filter((e) => e.importKey != null).toArray()
    const products = await db.products.filter(isImportedProduct).toArray()

    const wipe = async (table: SyncTable, rows: { id: string }[]) => {
      for (const r of rows) await stageDelete(table, r.id, now)
    }

    await wipe('sales', sales)
    await wipe('expenses', expenses)
    await wipe('products', products)

    return { sales: sales.length, expenses: expenses.length, products: products.length }
  })
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

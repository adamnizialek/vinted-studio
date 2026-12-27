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
import { db } from './schema'

// ---------------------------------------------------------------------------
// Mapowanie nazwa tabeli -> typ encji. Wszystkie encje mają `id` i `updatedAt`.
// ---------------------------------------------------------------------------
export interface EntityMap {
  products: Product
  designs: Design
  models: AiModel
  accounts: Account
  sales: Sale
  expenses: Expense
  images: ImageRecord
  settings: AppSettings
}

/** Typowana mapa nazwa -> tabela Dexie; klucze to dokładnie SYNC_TABLES (pilnuje test). */
export const SYNC_TABLE_MAP: { [K in SyncTable]: Table<EntityMap[K], string> } = {
  products: db.products,
  designs: db.designs,
  models: db.models,
  accounts: db.accounts,
  sales: db.sales,
  expenses: db.expenses,
  images: db.images,
  settings: db.settings,
}

function tableOf<K extends SyncTable>(table: K): Table<EntityMap[K], string> {
  return SYNC_TABLE_MAP[table]
}

/** Encja zapisywana przez użytkownika — `updatedAt` jest opcjonalne (i tak je nadpiszemy). */
type Writable<T> = Omit<T, 'updatedAt'> & { updatedAt?: number }

// ---------------------------------------------------------------------------
// Etapowanie zapisu W OTWARTEJ transakcji wywołującego: wiersz + jego wpis w outboxie
// zawsze razem. Transakcja wywołującego musi obejmować daną tabelę i `db.outbox`.
// Wpis outboxu niesie `updatedAt` zapisywanego wiersza (wywołujący go ostemplował).
// ---------------------------------------------------------------------------

/** Upsert wiersza + wpis outboxu (deleted: 0, updatedAt = rec.updatedAt). */
export async function stageWrite<K extends SyncTable>(
  table: K,
  rec: EntityMap[K],
): Promise<void> {
  await tableOf(table).put(rec)
  await db.outbox.put({ table, id: rec.id, deleted: 0, updatedAt: rec.updatedAt })
}

/** Wstawienie NOWYCH wierszy (bulkAdd — duplikat klucza to błąd) + ich wpisy outboxu. */
export async function stageBulkAdd<K extends SyncTable>(
  table: K,
  recs: EntityMap[K][],
): Promise<void> {
  await tableOf(table).bulkAdd(recs)
  await db.outbox.bulkPut(
    recs.map((r) => ({ table, id: r.id, deleted: 0 as const, updatedAt: r.updatedAt })),
  )
}

/**
 * Usunięcie wiersza + tombstone w outboxie (deleted: 1, updatedAt = now).
 * `holdUntil` (ms) wstrzymuje wypchnięcie tombstone'u do tego czasu (okno „Cofnij”).
 */
export async function stageDelete(
  table: SyncTable,
  id: string,
  now: number,
  holdUntil?: number,
): Promise<void> {
  await tableOf(table).delete(id)
  await db.outbox.put(
    holdUntil == null
      ? { table, id, deleted: 1, updatedAt: now }
      : { table, id, deleted: 1, updatedAt: now, holdUntil },
  )
}

// ---------------------------------------------------------------------------
// Zapisy użytkownika — bumpują `updatedAt` i ZAWSZE dodają wpis do outboxu.
// (ścieżka synchronizacji używa applyRemote*, która outboxu NIE rusza.)
// ---------------------------------------------------------------------------

/** Zapis/aktualizacja całej encji przez użytkownika. */
export async function putEntity<K extends SyncTable>(
  table: K,
  rec: Writable<EntityMap[K]>,
): Promise<EntityMap[K]> {
  const now = Date.now()
  const stamped = { ...rec, updatedAt: now } as EntityMap[K]
  await db.transaction('rw', tableOf(table), db.outbox, async () => {
    await stageWrite(table, stamped)
  })
  return stamped
}

/** Częściowa aktualizacja istniejącej encji (scala zmiany). */
export async function patchEntity<K extends SyncTable>(
  table: K,
  id: string,
  changes: Partial<EntityMap[K]>,
): Promise<void> {
  const now = Date.now()
  await db.transaction('rw', tableOf(table), db.outbox, async () => {
    const existing = await tableOf(table).get(id)
    if (!existing) return
    const next = { ...existing, ...changes, updatedAt: now } as EntityMap[K]
    await stageWrite(table, next)
  })
}

/** Usunięcie przez użytkownika — kasuje wiersz lokalnie i kolejkuje tombstone. */
export async function deleteEntity(table: SyncTable, id: string): Promise<void> {
  const now = Date.now()
  await db.transaction('rw', tableOf(table), db.outbox, async () => {
    await stageDelete(table, id, now)
  })
}

// ---------------------------------------------------------------------------
// Ścieżka synchronizacji — zapis danych przysłanych ze zdalnego źródła.
// NIE dodaje wpisów do outboxu (inaczej powstałaby pętla pull->push).
// ---------------------------------------------------------------------------

/** Zastosowanie zdalnego upsertu. Zachowuje lokalny blob obrazu i klucz API. */
export async function applyRemoteUpsert<K extends SyncTable>(
  table: K,
  rec: EntityMap[K],
): Promise<void> {
  if (table === 'images') {
    const incoming = rec as ImageRecord
    const existing = await db.images.get(incoming.id)
    // Zdalny wiersz nie niesie bloba — nie kasuj lokalnie zbuforowanego.
    await db.images.put({ ...incoming, blob: incoming.blob ?? existing?.blob })
    return
  }
  if (table === 'settings') {
    const incoming = rec as AppSettings
    const existing = await db.settings.get('app')
    // Klucz API jest lokalny — nigdy nie nadpisuj go (pustym) zdalnym.
    await db.settings.put({
      ...incoming,
      id: 'app',
      geminiApiKey: existing?.geminiApiKey ?? '',
    })
    return
  }
  await tableOf(table).put(rec)
}

// Dane z serwera są nietypowane (`unknown`) — jedyne zawężenie do typu encji odbywa się
// tutaj, per tabela. Typ mapowany wymusza wpis dla każdej tabeli z SYNC_TABLES.
const REMOTE_UPSERT: { [K in SyncTable]: (rec: unknown) => Promise<void> } = {
  products: (rec) => applyRemoteUpsert('products', rec as Product),
  designs: (rec) => applyRemoteUpsert('designs', rec as Design),
  models: (rec) => applyRemoteUpsert('models', rec as AiModel),
  accounts: (rec) => applyRemoteUpsert('accounts', rec as Account),
  sales: (rec) => applyRemoteUpsert('sales', rec as Sale),
  expenses: (rec) => applyRemoteUpsert('expenses', rec as Expense),
  images: (rec) => applyRemoteUpsert('images', rec as ImageRecord),
  settings: (rec) => applyRemoteUpsert('settings', rec as AppSettings),
}

/** Zdalny upsert dla tabeli znanej dopiero w runtime (silnik synchronizacji). */
export function applyRemoteUpsertAny(table: SyncTable, rec: unknown): Promise<void> {
  return REMOTE_UPSERT[table](rec)
}

/** Zastosowanie zdalnego usunięcia (tombstone). */
export async function applyRemoteDelete(table: SyncTable, id: string): Promise<void> {
  await tableOf(table).delete(id)
}

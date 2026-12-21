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
// Mapowanie nazwa tabeli -> typ encji. Wszystkie encje maja `id` i `updatedAt`.
// ---------------------------------------------------------------------------
interface EntityMap {
  products: Product
  designs: Design
  models: AiModel
  accounts: Account
  sales: Sale
  expenses: Expense
  images: ImageRecord
  settings: AppSettings
}

function tableOf<K extends SyncTable>(table: K): Table<EntityMap[K], string> {
  return db.table(table) as unknown as Table<EntityMap[K], string>
}

/** Encja zapisywana przez uzytkownika — `updatedAt` jest opcjonalne (i tak je nadpiszemy). */
type Writable<T> = Omit<T, 'updatedAt'> & { updatedAt?: number }

// ---------------------------------------------------------------------------
// Zapisy uzytkownika — bumpuja `updatedAt` i ZAWSZE dodaja wpis do outboxu.
// (sciezka synchronizacji uzywa applyRemote*, ktora outboxu NIE rusza.)
// ---------------------------------------------------------------------------

/** Zapis/aktualizacja calej encji przez uzytkownika. */
export async function putEntity<K extends SyncTable>(
  table: K,
  rec: Writable<EntityMap[K]>,
): Promise<EntityMap[K]> {
  const now = Date.now()
  const stamped = { ...rec, updatedAt: now } as EntityMap[K]
  const id = (stamped as { id: string }).id
  await db.transaction('rw', tableOf(table), db.outbox, async () => {
    await tableOf(table).put(stamped)
    await db.outbox.put({ table, id, deleted: 0, updatedAt: now })
  })
  return stamped
}

/** Czesciowa aktualizacja istniejacej encji (scala zmiany). */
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
    await tableOf(table).put(next)
    await db.outbox.put({ table, id, deleted: 0, updatedAt: now })
  })
}

/** Usuniecie przez uzytkownika — kasuje wiersz lokalnie i kolejkuje tombstone. */
export async function deleteEntity(table: SyncTable, id: string): Promise<void> {
  const now = Date.now()
  await db.transaction('rw', tableOf(table), db.outbox, async () => {
    await tableOf(table).delete(id)
    await db.outbox.put({ table, id, deleted: 1, updatedAt: now })
  })
}

// ---------------------------------------------------------------------------
// Sciezka synchronizacji — zapis danych przyslanych ze zdalnego zrodla.
// NIE dodaje wpisow do outboxu (inaczej powstalaby petla pull->push).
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

/** Zastosowanie zdalnego usuniecia (tombstone). */
export async function applyRemoteDelete(table: SyncTable, id: string): Promise<void> {
  await tableOf(table).delete(id)
}

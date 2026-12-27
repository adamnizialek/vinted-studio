// Bidirectional delta sync: push the outbox, pull deltas, apply with client-side
// last-write-wins, clear acked outbox entries, advance the cursor — all in one round
// trip. Depends only on the RemoteClient interface, so it is testable with a fake.

import {
  applyRemoteDelete,
  applyRemoteUpsertAny,
  db,
  SYNC_TABLE_MAP,
  type OutboxEntry,
} from '@/db/db'
import { SYNC_TABLES, lwwAccepts, type SyncTable } from './core'
import type { PushRow, SyncResponse } from './protocol'
import type { RemoteClient } from './remote'
import { stripForPush } from './serialize'

const CURSOR_KEY = 'cursor'
const SEEDED_KEY = 'seeded'

/**
 * Every table a sync step may touch: the synced entity tables plus the device-local
 * queues and the cursor. Used as ONE transaction scope so a step lands all-or-nothing.
 * Only Dexie calls may be awaited inside it — a fetch would let IndexedDB auto-commit.
 */
function syncScope() {
  return [...Object.values(SYNC_TABLE_MAP), db.outbox, db.blob_outbox, db.sync_meta]
}

/**
 * One-time migration: enqueue every existing local row (and image blob) so the data
 * created before sync was enabled gets pushed to the cloud. Idempotent — guarded by a
 * 'seeded' flag, and re-queuing is harmless (server LWW skips ties). Atomic: the flag
 * is set in the same transaction as the queue rows, so a crash midway re-seeds fully.
 */
export async function seedOutbox(): Promise<void> {
  const fallback = Date.now()
  await db.transaction('rw', syncScope(), async () => {
    const flag = await db.sync_meta.get(SEEDED_KEY)
    if (flag?.value) return
    for (const table of SYNC_TABLES) {
      const entries: OutboxEntry[] = []
      // each() walks a cursor — one row in memory at a time (image rows carry blobs).
      await db.table(table).each((rec: { id: string; updatedAt?: number }) => {
        entries.push({ table, id: rec.id, deleted: 0, updatedAt: rec.updatedAt ?? fallback })
      })
      await db.outbox.bulkPut(entries)
    }
    const withBlob: { id: string }[] = []
    await db.images.each((img) => {
      if (img.blob) withBlob.push({ id: img.id })
    })
    await db.blob_outbox.bulkPut(withBlob)
    await db.sync_meta.put({ key: SEEDED_KEY, value: true })
  })
}

async function getCursor(): Promise<number> {
  const m = await db.sync_meta.get(CURSOR_KEY)
  return typeof m?.value === 'number' ? m.value : 0
}

export interface SyncOutcome {
  pushed: number
  pulled: number
  cursor: number
}

/** Run one push+pull round trip. Throws (SyncError) on transport failure. */
export async function runSync(remote: RemoteClient): Promise<SyncOutcome> {
  const cursor = await getCursor()

  // 1) Build the push from the outbox. Snapshot entries to safely clear them later.
  // Usuniecia, ktore mozna jeszcze cofnac (holdUntil), czekaja lokalnie — nie wypychamy
  // ich przed koncem okna, by tombstone obrazu nie skasowal pliku w R2 przed „Cofnij”.
  const now = Date.now()
  const snapshot = (await db.outbox.toArray()).filter((e) => !(e.holdUntil && e.holdUntil > now))
  const push: Partial<Record<SyncTable, PushRow[]>> = {}
  for (const e of snapshot) {
    let row: PushRow
    if (e.deleted === 1) {
      row = { id: e.id, deleted: 1, updatedAt: e.updatedAt, data: null }
    } else {
      const rec = (await db.table(e.table).get(e.id)) as Record<string, unknown> | undefined
      if (!rec) continue // row vanished without a tombstone — nothing to push
      row = {
        id: e.id,
        deleted: 0,
        updatedAt: rec.updatedAt as number,
        data: stripForPush(e.table, rec),
      }
    }
    ;(push[e.table] ??= []).push(row)
  }

  // 2) One round trip — the only network call, outside any transaction.
  const res = await remote.postSync({ cursor, push })

  // 3–5) Apply, clear the outbox and advance the cursor atomically: if any step throws,
  //      nothing lands and the next sync re-pulls from the same cursor.
  const pulled = await db.transaction('rw', syncScope(), () => commitPull(res, snapshot))
  return { pushed: snapshot.length, pulled, cursor: res.cursor }
}

/** Steps 3–5 of runSync. Must run inside the syncScope() transaction. */
async function commitPull(res: SyncResponse, snapshot: OutboxEntry[]): Promise<number> {
  // 3) Apply pulled rows with client-side LWW (protects unsynced local edits).
  let pulled = 0
  for (const table of SYNC_TABLES) {
    const rows = res.pull[table]
    if (!rows) continue
    for (const r of rows) {
      const local = (await db.table(table).get(r.id)) as { updatedAt?: number } | undefined
      if (!lwwAccepts(r.updatedAt, local?.updatedAt)) continue
      if (r.deleted === 1) {
        await applyRemoteDelete(table, r.id)
        await db.blob_outbox.delete(r.id)
      } else {
        await applyRemoteUpsertAny(table, { ...(r.data as object), id: r.id, updatedAt: r.updatedAt })
      }
      pulled++
    }
  }

  // 4) Clear outbox entries unchanged since the push snapshot (a row edited mid-sync
  //    will differ and stay queued for the next push).
  for (const e of snapshot) {
    const cur = await db.outbox.get([e.table, e.id])
    if (cur && cur.deleted === e.deleted && cur.updatedAt === e.updatedAt) {
      await db.outbox.delete([e.table, e.id])
    }
  }

  // 5) Advance the cursor — committed together with everything above.
  await db.sync_meta.put({ key: CURSOR_KEY, value: res.cursor })
  return pulled
}

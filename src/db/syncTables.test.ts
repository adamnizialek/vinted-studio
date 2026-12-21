import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { SYNC_TABLES } from '@/sync/core'
import { SYNC_TABLE_MAP } from './writes'
import { db } from './schema'

// The synced table list lives in three places — sync/core.ts (SYNC_TABLES), the typed
// Dexie map in writes.ts, and the D1 migrations. A table missing from one of them
// would sync one way only (or fail on the server), so keep them in lockstep.
// No synced table is local-only today; device-local tables (outbox, blob_outbox,
// sync_meta) are deliberately NOT in SYNC_TABLES and so are not expected in D1.

const migrationsDir = fileURLToPath(new URL('../../migrations/', import.meta.url))
const migrationsSql = readdirSync(migrationsDir)
  .filter((f) => f.endsWith('.sql'))
  .map((f) => readFileSync(migrationsDir + f, 'utf8'))
  .join('\n')

describe('synced table registry', () => {
  it('the typed table map in writes.ts covers exactly SYNC_TABLES', () => {
    expect(Object.keys(SYNC_TABLE_MAP).sort()).toEqual([...SYNC_TABLES].sort())
  })

  it('maps each name to the Dexie table of the same name', () => {
    for (const t of SYNC_TABLES) {
      expect(SYNC_TABLE_MAP[t].name).toBe(t)
      expect(db.tables.map((x) => x.name)).toContain(t)
    }
  })

  it.each(SYNC_TABLES)('%s has a CREATE TABLE in migrations/*.sql', (t) => {
    expect(migrationsSql).toMatch(new RegExp(`CREATE TABLE (IF NOT EXISTS )?${t}\\s*\\(`, 'i'))
  })
})

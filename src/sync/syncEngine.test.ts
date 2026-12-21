import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { db, putEntity } from '@/db/db'
import { runSync, seedOutbox } from './syncEngine'
import { SYNC_TABLES } from './core'
import type { RemoteClient } from './remote'
import type { SyncRequest, SyncResponse } from './protocol'

async function clearAll() {
  await Promise.all([
    ...SYNC_TABLES.map((t) => db.table(t).clear()),
    db.outbox.clear(),
    db.sync_meta.clear(),
    db.blob_outbox.clear(),
  ])
}
beforeEach(clearAll)

function fakeRemote(
  response: SyncResponse,
  capture?: (req: SyncRequest) => void,
): RemoteClient {
  return {
    postSync: vi.fn(async (req: SyncRequest) => {
      capture?.(req)
      return response
    }),
    putBlob: vi.fn(async () => {}),
    getBlob: vi.fn(async () => undefined),
  }
}

const account = (id: string) => ({ id, name: 'A', color: '#000', createdAt: 1, updatedAt: 1 })

const product = (id: string, name: string, updatedAt: number) => ({
  id,
  name,
  updatedAt,
  createdAt: 1,
  condition: 'dobry' as const,
  currency: 'PLN',
  quantity: 1,
  status: 'in_stock' as const,
  photoIds: [],
  generatedPhotoIds: [],
  descriptions: [],
  tags: [],
})

describe('runSync — push', () => {
  it('pushes outbox entries, clears them, and advances the cursor', async () => {
    await putEntity('accounts', account('a1'))
    let captured: SyncRequest | undefined
    const remote = fakeRemote({ cursor: 42, ack: { accounts: ['a1'] }, pull: {} }, (r) => {
      captured = r
    })

    const out = await runSync(remote)

    expect(captured?.push?.accounts).toHaveLength(1)
    expect(captured?.push?.accounts?.[0].id).toBe('a1')
    expect(out.pushed).toBe(1)
    expect(await db.outbox.toArray()).toHaveLength(0)
    expect((await db.sync_meta.get('cursor'))?.value).toBe(42)
  })

  it('pushes a tombstone (deleted:1, no data) for a locally deleted row', async () => {
    await putEntity('accounts', account('a1'))
    await db.outbox.clear()
    const { deleteEntity } = await import('@/db/db')
    await deleteEntity('accounts', 'a1')
    let captured: SyncRequest | undefined
    const remote = fakeRemote({ cursor: 1, ack: { accounts: ['a1'] }, pull: {} }, (r) => {
      captured = r
    })

    await runSync(remote)

    expect(captured?.push?.accounts?.[0]).toMatchObject({ id: 'a1', deleted: 1, data: null })
  })
})

describe('runSync — pull', () => {
  it('applies a pulled upsert into Dexie', async () => {
    const remote = fakeRemote({
      cursor: 5,
      ack: {},
      pull: { products: [{ id: 'p1', deleted: 0, updatedAt: 100, data: product('p1', 'Remote', 100) }] },
    })

    await runSync(remote)

    expect((await db.products.get('p1'))?.name).toBe('Remote')
  })

  it('applies a pulled tombstone by deleting the local row', async () => {
    await putEntity('accounts', account('a1'))
    await db.outbox.clear()
    const remote = fakeRemote({
      cursor: 9,
      ack: {},
      // tombstone newer than the local row -> accepted
      pull: { accounts: [{ id: 'a1', deleted: 1, updatedAt: Date.now() + 100000, data: null }] },
    })

    await runSync(remote)

    expect(await db.accounts.get('a1')).toBeUndefined()
  })

  it('does not let an older pulled row clobber a newer local edit (client-side LWW)', async () => {
    await putEntity('products', product('p1', 'Local', 1)) // stamped updatedAt = now (large)
    await db.outbox.clear()
    const remote = fakeRemote({
      cursor: 3,
      ack: {},
      pull: { products: [{ id: 'p1', deleted: 0, updatedAt: 100, data: product('p1', 'StaleRemote', 100) }] },
    })

    await runSync(remote)

    expect((await db.products.get('p1'))?.name).toBe('Local')
  })
})

describe('runSync — atomic apply', () => {
  afterEach(() => vi.restoreAllMocks())

  /** Local state: cursor 7, one queued account, one image with a pending blob upload. */
  async function seedLocal() {
    await db.sync_meta.put({ key: 'cursor', value: 7 })
    await putEntity('accounts', account('a1'))
    await db.images.put({
      id: 'img1', mime: 'image/jpeg', width: 1, height: 1, thumb: '', kind: 'product',
      createdAt: 1, updatedAt: 1,
    })
    await db.blob_outbox.put({ id: 'img1' })
  }

  // products apply first, then the image tombstone (touches blob_outbox), then settings.
  const pullTouchingEverything = (): SyncResponse => ({
    cursor: 99,
    ack: { accounts: ['a1'] },
    pull: {
      products: [{ id: 'p1', deleted: 0, updatedAt: 100, data: product('p1', 'Remote', 100) }],
      images: [{ id: 'img1', deleted: 1, updatedAt: 100, data: null }],
      settings: [{ id: 'app', deleted: 0, updatedAt: 100, data: { id: 'app' } }],
    },
  })

  async function expectUntouched() {
    expect((await db.sync_meta.get('cursor'))?.value).toBe(7)
    expect(await db.products.get('p1')).toBeUndefined()
    expect(await db.images.get('img1')).toBeDefined()
    expect(await db.blob_outbox.get('img1')).toBeDefined()
    expect(await db.outbox.get(['accounts', 'a1'])).toBeDefined()
  }

  it('rolls back every applied row when a later row fails to apply', async () => {
    await seedLocal()
    vi.spyOn(db.settings, 'put').mockRejectedValue(new Error('apply failed'))

    await expect(runSync(fakeRemote(pullTouchingEverything()))).rejects.toThrow('apply failed')

    await expectUntouched()
  })

  it('rolls back applied rows and outbox clearing when the cursor write fails', async () => {
    await seedLocal()
    vi.spyOn(db.sync_meta, 'put').mockRejectedValue(new Error('cursor failed'))

    await expect(runSync(fakeRemote(pullTouchingEverything()))).rejects.toThrow('cursor failed')

    vi.restoreAllMocks()
    await expectUntouched()
  })

  it('commits apply, outbox clear and cursor together on success', async () => {
    await seedLocal()

    await runSync(fakeRemote(pullTouchingEverything()))

    expect((await db.sync_meta.get('cursor'))?.value).toBe(99)
    expect((await db.products.get('p1'))?.name).toBe('Remote')
    expect(await db.images.get('img1')).toBeUndefined()
    expect(await db.blob_outbox.get('img1')).toBeUndefined()
    expect(await db.outbox.get(['accounts', 'a1'])).toBeUndefined()
  })
})

describe('seedOutbox', () => {
  it('queues every synced row and every local blob once, then is a no-op', async () => {
    await db.accounts.put(account('a1'))
    await db.images.bulkPut([
      { id: 'i1', mime: 'image/jpeg', width: 1, height: 1, thumb: '', kind: 'product', createdAt: 1, updatedAt: 5, blob: new Blob(['x']) },
      { id: 'i2', mime: 'image/jpeg', width: 1, height: 1, thumb: '', kind: 'product', createdAt: 1, updatedAt: 6 },
    ])

    await seedOutbox()

    const queued = (await db.outbox.toArray()).map((e) => `${e.table}:${e.id}:${e.updatedAt}`).sort()
    expect(queued).toEqual(['accounts:a1:1', 'images:i1:5', 'images:i2:6'])
    expect((await db.blob_outbox.toArray()).map((b) => b.id)).toEqual(['i1'])

    await db.outbox.clear()
    await seedOutbox()
    expect(await db.outbox.count()).toBe(0)
  })
})

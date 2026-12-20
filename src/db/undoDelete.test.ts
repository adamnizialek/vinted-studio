// Deleting a size must never take the model with it, and every delete (size, model,
// standalone product) can be undone exactly — including photos — before sync pushes it.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  db,
  DELETE_HOLD_MS,
  deleteDesignCascade,
  deleteProductCascade,
  dissolveDesign,
  restoreDeleted,
} from './db'
import type { Design, ImageRecord, Product } from './types'
import { runSync } from '@/sync/syncEngine'
import type { RemoteClient } from '@/sync/remote'
import type { SyncRequest } from '@/sync/protocol'

const product = (id: string, over: Partial<Product> = {}): Product => ({
  id, name: '', condition: 'dobry', currency: 'PLN', quantity: 1, status: 'in_stock',
  photoIds: [], generatedPhotoIds: [], descriptions: [], tags: [], createdAt: 1, updatedAt: 1,
  ...over,
})

const image = (id: string, over: Partial<ImageRecord> = {}): ImageRecord => ({
  id, blob: new Blob([`bytes-${id}`]), mime: 'image/jpeg', width: 2048, height: 2048,
  thumb: `thumb-${id}`, kind: 'product', createdAt: 1, updatedAt: 1, ...over,
})

const shoes = (): Design => ({
  id: 'd1', name: 'Buty Nike Air', brand: 'Nike', tags: ['buty'],
  photoIds: ['i1', 'i2'], generatedPhotoIds: ['g1'],
  descriptions: [{ id: 'ds1', style: 'casual', title: 'Nike Air', body: 'Super buty', createdAt: 1 }],
  listings: [{ accountId: 'a1', listedAt: 5 }],
  listingDraft: { title: 'Nike Air', body: 'opis', generatedAt: 7 },
  createdAt: 1, updatedAt: 1,
} as unknown as Design)

async function seedShoes() {
  await db.designs.put(shoes())
  await db.images.bulkPut([
    image('i1', { designId: 'd1' }),
    image('i2', { designId: 'd1', blob: undefined }), // pełny plik tylko w R2
    image('g1', { designId: 'd1', kind: 'generated' }),
  ])
  await db.blob_outbox.put({ id: 'g1' }) // jeszcze niewysłany do R2
  await db.products.bulkPut([
    product('p38', { designId: 'd1', sizeLabel: '38', listingPrice: 150, createdAt: 2 }),
    product('p39', { designId: 'd1', sizeLabel: '39', listingPrice: 160, createdAt: 3 }),
  ])
  await db.outbox.clear()
}

const without = <T extends { updatedAt: number }>(r: T | undefined) => {
  if (!r) return r
  const { updatedAt: _u, ...rest } = r
  return rest
}

function fakeRemote(capture: (req: SyncRequest) => void): RemoteClient {
  return {
    postSync: vi.fn(async (req: SyncRequest) => {
      capture(req)
      return { cursor: 1, ack: {}, pull: {} }
    }),
    putBlob: vi.fn(async () => {}),
    getBlob: vi.fn(async () => undefined),
  }
}

beforeEach(async () => {
  vi.useRealTimers()
  await Promise.all([
    db.products.clear(), db.designs.clear(), db.images.clear(),
    db.outbox.clear(), db.blob_outbox.clear(), db.sync_meta.clear(),
  ])
})

describe('deleting sizes never wipes the model', () => {
  it('deleting every size one by one leaves the model with its photos, descriptions, listings and draft', async () => {
    await seedShoes()
    await deleteProductCascade('p38')
    await deleteProductCascade('p39')

    expect(await db.products.where('designId').equals('d1').count()).toBe(0)
    expect(without(await db.designs.get('d1'))).toEqual(without(shoes()))
    expect(await db.images.count()).toBe(3)
    expect(await db.blob_outbox.get('g1')).toBeTruthy()
    expect(await db.outbox.get(['designs', 'd1'])).toBeUndefined()
    expect(await db.outbox.get(['images', 'i1'])).toBeUndefined()
  })
})

describe('a model with no sizes', () => {
  it('is not deleted by dissolving it (no one to copy the photos to)', async () => {
    await seedShoes()
    await deleteProductCascade('p38')
    await deleteProductCascade('p39')
    await dissolveDesign('d1')
    expect(await db.designs.get('d1')).toBeTruthy()
    expect(await db.images.count()).toBe(3)
  })
})

describe('Cofnij (restoreDeleted)', () => {
  it('brings a deleted size back exactly and queues it for sync', async () => {
    await seedShoes()
    const before = await db.products.get('p38')
    const deleted = await deleteProductCascade('p38')
    expect(await restoreDeleted(deleted!)).toBe(true)

    expect(without(await db.products.get('p38'))).toEqual(without(before))
    expect(await db.outbox.get(['products', 'p38'])).toMatchObject({ deleted: 0 })
    expect((await db.outbox.get(['products', 'p38']))?.holdUntil).toBeUndefined()
  })

  it('brings a deleted model back exactly: design, every size, every photo with its file', async () => {
    await seedShoes()
    const sizesBefore = await db.products.where('designId').equals('d1').toArray()
    const imagesBefore = await db.images.toArray()
    const deleted = await deleteDesignCascade('d1')
    expect(await db.designs.get('d1')).toBeUndefined()
    expect(await db.images.count()).toBe(0)

    expect(await restoreDeleted(deleted!)).toBe(true)

    expect(without(await db.designs.get('d1'))).toEqual(without(shoes()))
    const sizesAfter = await db.products.where('designId').equals('d1').toArray()
    expect(sizesAfter.map(without)).toEqual(sizesBefore.map(without))
    const imagesAfter = await db.images.toArray()
    expect(imagesAfter.map((i) => i.id).sort()).toEqual(['g1', 'i1', 'i2'])
    for (const img of imagesBefore) {
      const back = await db.images.get(img.id)
      expect(back?.thumb).toBe(img.thumb)
      expect(back?.blob ? await back.blob.text() : undefined).toBe(img.blob ? await img.blob.text() : undefined)
    }
    // The not-yet-uploaded file is queued again; files already in R2 were never touched.
    expect((await db.blob_outbox.toArray()).map((b) => b.id)).toEqual(['g1'])
    for (const id of ['d1', 'p38', 'p39']) {
      const table = id === 'd1' ? 'designs' : 'products'
      expect(await db.outbox.get([table, id])).toMatchObject({ deleted: 0 })
    }
  })

  it('brings a standalone product back with its photos', async () => {
    await db.images.put(image('s1', { productId: 'solo' }))
    await db.products.put(product('solo', { name: 'Kurtka', photoIds: ['s1'] }))
    const deleted = await deleteProductCascade('solo')
    expect(await db.images.get('s1')).toBeUndefined()
    expect(await restoreDeleted(deleted!)).toBe(true)
    expect((await db.products.get('solo'))?.photoIds).toEqual(['s1'])
    expect(await (await db.images.get('s1'))!.blob!.text()).toBe('bytes-s1')
  })

  it('refuses to restore a size whose model is gone, changing nothing', async () => {
    await seedShoes()
    const size = await deleteProductCascade('p38')
    await deleteDesignCascade('d1')
    expect(await restoreDeleted(size!)).toBe(false)
    expect(await db.products.get('p38')).toBeUndefined()
  })

  it('re-uploads a local photo file when its tombstone already reached the cloud', async () => {
    await seedShoes()
    const deleted = await deleteDesignCascade('d1')
    await db.outbox.clear() // as if the hold ran out and sync pushed the tombstones
    await restoreDeleted(deleted!)
    const queued = (await db.blob_outbox.toArray()).map((b) => b.id).sort()
    expect(queued).toEqual(['g1', 'i1']) // i2 had no local file to send
  })
})

describe('held tombstones', () => {
  it('sync does not push a delete during the undo window, and pushes it after', async () => {
    await seedShoes()
    await deleteDesignCascade('d1')

    let pushed: SyncRequest | undefined
    await runSync(fakeRemote((r) => (pushed = r)))
    expect(Object.values(pushed?.push ?? {}).flat()).toHaveLength(0)
    expect(await db.outbox.get(['images', 'i1'])).toMatchObject({ deleted: 1 })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + DELETE_HOLD_MS + 1)
    await runSync(fakeRemote((r) => (pushed = r)))
    expect(pushed?.push?.images?.map((r) => r.id).sort()).toEqual(['g1', 'i1', 'i2'])
    expect(pushed?.push?.designs?.[0]).toMatchObject({ id: 'd1', deleted: 1 })
    expect(await db.outbox.count()).toBe(0)
  })
})

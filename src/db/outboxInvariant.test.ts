import { beforeEach, describe, it, expect } from 'vitest'
import {
  db,
  groupProducts,
  attachProductsToDesign,
  dissolveDesign,
  deleteProductCascade,
  deleteModelCascade,
  deleteDesignCascade,
  importSales,
  importExpenses,
  importStock,
  clearImportedData,
  restoreDeleted,
} from './db'
import { SYNC_TABLES, type SyncTable } from '@/sync/core'
import type { AiModel, Design, ImageRecord, Product } from './types'

// Invariant: every user write that adds, changes or deletes a row in a synced table
// also queues an outbox row for it — upsert (deleted: 0, updatedAt = the row's) or
// tombstone (deleted: 1). A missing entry means the change never reaches the cloud.

const product = (id: string, over: Partial<Product> = {}): Product => ({
  id, name: id, condition: 'dobry', currency: 'PLN', quantity: 1, status: 'in_stock',
  photoIds: [], generatedPhotoIds: [], descriptions: [], tags: [], createdAt: 1, updatedAt: 1,
  ...over,
})

const image = (id: string, over: Partial<ImageRecord> = {}): ImageRecord => ({
  id, mime: 'image/jpeg', width: 10, height: 10, thumb: '', kind: 'product',
  createdAt: 1, updatedAt: 1, ...over,
})

const design = (id: string, over: Partial<Design> = {}): Design => ({
  id, name: 'Model', tags: [], photoIds: [], generatedPhotoIds: [], descriptions: [],
  createdAt: 1, updatedAt: 1, ...over,
})

type Snapshot = Record<SyncTable, Map<string, string>>

async function snapshot(): Promise<Snapshot> {
  const out = {} as Snapshot
  for (const t of SYNC_TABLES) {
    const rows = (await db.table(t).toArray()) as { id: string }[]
    out[t] = new Map(rows.map((r) => [r.id, JSON.stringify(r)]))
  }
  return out
}

/** Runs `op` and checks the outbox mirrors exactly the rows it added/changed/deleted. */
async function expectOutboxMirrors(op: () => Promise<unknown>): Promise<number> {
  await db.outbox.clear()
  const before = await snapshot()
  await op()
  const after = await snapshot()
  const outbox = await db.outbox.toArray()
  const queued = new Map(outbox.map((e) => [`${e.table}:${e.id}`, e]))

  const expected = new Set<string>()
  for (const t of SYNC_TABLES) {
    for (const [id, json] of after[t]) {
      if (before[t].get(id) === json) continue
      const key = `${t}:${id}`
      expected.add(key)
      const entry = queued.get(key)
      expect(entry, `missing upsert outbox row for ${key}`).toBeDefined()
      expect(entry!.deleted, key).toBe(0)
      expect(entry!.updatedAt, key).toBe((JSON.parse(json) as { updatedAt: number }).updatedAt)
    }
    for (const id of before[t].keys()) {
      if (after[t].has(id)) continue
      const key = `${t}:${id}`
      expected.add(key)
      const entry = queued.get(key)
      expect(entry, `missing tombstone outbox row for ${key}`).toBeDefined()
      expect(entry!.deleted, key).toBe(1)
    }
  }
  // And nothing queued for rows the operation did not touch.
  expect([...queued.keys()].sort()).toEqual([...expected].sort())
  return expected.size
}

beforeEach(async () => {
  await Promise.all([
    ...SYNC_TABLES.map((t) => db.table(t).clear()),
    db.outbox.clear(), db.sync_meta.clear(), db.blob_outbox.clear(),
  ])
})

describe('outbox invariant: every synced write queues a matching outbox row', () => {
  it('groupProducts', async () => {
    await db.images.bulkPut([image('i1', { productId: 'p1' }), image('i2', { productId: 'p2' })])
    await db.products.bulkPut([
      product('p1', { photoIds: ['i1'], status: 'listed', accountId: 'a1', listedAt: 5 }),
      product('p2', { photoIds: ['i2'] }),
      product('untouched'),
    ])
    const changed = await expectOutboxMirrors(() => groupProducts(['p1', 'p2'], 'p1'))
    expect(changed).toBe(5) // design + 2 images + 2 products
  })

  it('attachProductsToDesign', async () => {
    await db.designs.put(design('d1', { photoIds: ['di'] }))
    await db.images.bulkPut([image('di', { designId: 'd1' }), image('i3', { productId: 'p3' })])
    await db.products.bulkPut([
      product('m1', { designId: 'd1', name: '' }),
      product('p3', { photoIds: ['i3'], status: 'listed', accountId: 'a1', listedAt: 7 }),
    ])
    const changed = await expectOutboxMirrors(() => attachProductsToDesign('d1', ['p3']))
    // design + image i3 + p3; m1 is unlisted and the model was unmarked, so it stays as it was
    expect(changed).toBe(3)
  })

  it('dissolveDesign', async () => {
    await db.designs.put(design('d1', { photoIds: ['di'], generatedPhotoIds: ['dg'] }))
    await db.images.bulkPut([
      image('di', { designId: 'd1' }),
      image('dg', { designId: 'd1', kind: 'generated' }),
    ])
    await db.products.bulkPut([
      product('m1', { designId: 'd1', name: '' }),
      product('m2', { designId: 'd1', name: '' }),
    ])
    // 2 members + 4 cloned images + 2 deleted shared images + deleted design
    expect(await expectOutboxMirrors(() => dissolveDesign('d1'))).toBe(9)
  })

  it('deleteProductCascade (standalone product with images)', async () => {
    await db.images.bulkPut([image('i1', { productId: 'p1' }), image('g1', { productId: 'p1' })])
    await db.products.put(product('p1', { photoIds: ['i1'], generatedPhotoIds: ['g1'] }))
    expect(await expectOutboxMirrors(() => deleteProductCascade('p1'))).toBe(3)
  })

  it('deleteProductCascade (one of several design members)', async () => {
    await db.designs.put(design('d1'))
    await db.products.bulkPut([
      product('m1', { designId: 'd1', name: '' }),
      product('m2', { designId: 'd1', name: '' }),
    ])
    expect(await expectOutboxMirrors(() => deleteProductCascade('m1'))).toBe(1)
  })

  it('deleteProductCascade (last design member keeps the design)', async () => {
    await db.designs.put(design('d1', { photoIds: ['di'] }))
    await db.images.put(image('di', { designId: 'd1' }))
    await db.products.put(product('m1', { designId: 'd1', name: '' }))
    expect(await expectOutboxMirrors(() => deleteProductCascade('m1'))).toBe(1)
  })

  it('restoreDeleted (standalone product with images)', async () => {
    await db.images.bulkPut([image('i1', { productId: 'p1' }), image('g1', { productId: 'p1' })])
    await db.products.put(product('p1', { photoIds: ['i1'], generatedPhotoIds: ['g1'] }))
    const deleted = await deleteProductCascade('p1')
    expect(await expectOutboxMirrors(() => restoreDeleted(deleted!))).toBe(3)
  })

  it('restoreDeleted (whole design with members)', async () => {
    await db.designs.put(design('d1', { photoIds: ['di'] }))
    await db.images.put(image('di', { designId: 'd1' }))
    await db.products.bulkPut([
      product('m1', { designId: 'd1', name: '' }),
      product('m2', { designId: 'd1', name: '' }),
    ])
    const deleted = await deleteDesignCascade('d1')
    // design + image + 2 members, each re-queued as an upsert
    expect(await expectOutboxMirrors(() => restoreDeleted(deleted!))).toBe(4)
  })

  it('deleteModelCascade', async () => {
    const model: AiModel = {
      id: 'mod1', name: 'Ola', referenceImageIds: ['r1', 'r2'], createdAt: 1, updatedAt: 1,
    }
    await db.models.put(model)
    await db.images.bulkPut([
      image('r1', { modelId: 'mod1', kind: 'reference' }),
      image('r2', { modelId: 'mod1', kind: 'reference' }),
    ])
    expect(await expectOutboxMirrors(() => deleteModelCascade('mod1'))).toBe(3)
  })

  it('deleteDesignCascade', async () => {
    await db.designs.put(design('d1', { photoIds: ['di'], generatedPhotoIds: ['dg'] }))
    await db.images.bulkPut([image('di', { designId: 'd1' }), image('dg', { designId: 'd1' })])
    await db.products.bulkPut([
      product('m1', { designId: 'd1', name: '' }),
      product('m2', { designId: 'd1', name: '' }),
      product('solo'),
    ])
    expect(await expectOutboxMirrors(() => deleteDesignCascade('d1'))).toBe(5)
  })

  it('importSales, importExpenses and importStock', async () => {
    expect(
      await expectOutboxMirrors(() =>
        importSales(
          [
            { soldAt: 1_700_000_000_000, productName: 'Bluza', salePrice: 50, status: 'completed' },
            { soldAt: 1_700_000_100_000, productName: 'Kurtka', salePrice: 80, status: 'returned' },
          ],
          'a1',
        ),
      ),
    ).toBe(2)
    expect(
      await expectOutboxMirrors(() =>
        importExpenses(
          [{ incurredAt: 1_700_000_000_000, description: 'Podbicie', amount: 5, kind: 'boost' }],
          'a1',
        ),
      ),
    ).toBe(1)
    expect(
      await expectOutboxMirrors(() =>
        importStock([{ name: 'Koszulka', purchaseCost: 35 }, { name: 'Czapka', purchaseCost: 10 }]),
      ),
    ).toBe(2)
  })

  it('clearImportedData', async () => {
    await importSales(
      [{ soldAt: 1_700_000_000_000, productName: 'Bluza', salePrice: 50, status: 'completed' }],
      'a1',
    )
    await importStock([{ name: 'Koszulka', purchaseCost: 35 }])
    await db.products.put(product('manual'))
    expect(await expectOutboxMirrors(() => clearImportedData())).toBe(2)
  })
})

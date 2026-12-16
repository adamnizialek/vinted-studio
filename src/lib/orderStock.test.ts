import { describe, expect, it } from 'vitest'
import type { Design, Product } from '../db/types'
import { importKeyFor, orderStockStatus, planOrderStock, unitCosts, type DeliveredOrder } from './orderStock'

const ids = () => {
  let n = 0
  return () => `id${++n}`
}
const opts = () => ({ now: 1000, newId: ids() })

const chelsea: Design = {
  id: 'dChelsea',
  name: 'Męskie buty Chelsea, czarne',
  tags: [],
  photoIds: ['img1'],
  generatedPhotoIds: [],
  descriptions: [],
  createdAt: 1,
  updatedAt: 1,
}

const unit = (over: Partial<Product>): Product => ({
  id: 'u',
  name: '',
  condition: 'nowy_bez_metki',
  currency: 'PLN',
  quantity: 1,
  status: 'in_stock',
  photoIds: [],
  generatedPhotoIds: [],
  descriptions: [],
  tags: [],
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

const order = (over: Partial<DeliveredOrder> = {}): DeliveredOrder => ({
  orderNo: '3078293231286606',
  orderedAt: '2026-11-28',
  title: 'Męskie buty Chelsea, czarne',
  total: 826.16,
  lines: [{ size: '42', qty: 5 }],
  ...over,
})

describe('unitCosts', () => {
  it('splits the order total so the units add up to it exactly', () => {
    const c = unitCosts(474.13, 3)
    expect(c).toEqual([158.05, 158.04, 158.04])
    expect(Math.round(c.reduce((a, b) => a + b, 0) * 100)).toBe(47413)
  })
  it('gives nothing for no units', () => expect(unitCosts(10, 0)).toEqual([]))
})

describe('planOrderStock', () => {
  it('adds one in-stock unit per pair under the matching model, landed cost and order note on each', () => {
    const plan = planOrderStock([order()], [], [chelsea], opts())
    expect(plan.newDesigns).toEqual([])
    expect(plan.newProducts).toHaveLength(5)
    for (const p of plan.newProducts) {
      expect(p).toMatchObject({ designId: 'dChelsea', sizeLabel: '42', status: 'in_stock', name: '', currency: 'PLN' })
      expect(p.notes).toContain('3078293231286606')
    }
    expect(plan.newProducts.map((p) => p.importKey)).toContain(importKeyFor('3078293231286606', '42', 5))
    expect(plan.newProducts.reduce((s, p) => s + Math.round((p.purchasePrice ?? 0) * 100), 0)).toBe(82616)
  })

  it('creates the model with its photo when none matches', () => {
    const o = order({ orderNo: '1111111111111111', title: 'Kowbojki czarne', total: 640.97, lines: [{ size: '43', qty: 4 }], photoId: 'imgB' })
    const plan = planOrderStock([o], [], [chelsea], opts())
    expect(plan.newDesigns).toHaveLength(1)
    expect(plan.newDesigns[0]).toMatchObject({ name: 'Kowbojki czarne', photoIds: ['imgB'] })
    expect(new Set(plan.newProducts.map((p) => p.designId))).toEqual(new Set([plan.newDesigns[0].id]))
  })

  it('puts two orders of the same new model under one model', () => {
    const a = order({ orderNo: '1111111111111111', title: 'Kowbojki czarne', total: 640.97, lines: [{ size: '43', qty: 4 }] })
    const b = order({ orderNo: '3333333333333333', title: 'Kowbojki czarne', total: 474.13, lines: [{ size: '44', qty: 1 }, { size: '42', qty: 2 }] })
    const plan = planOrderStock([a, b], [], [], opts())
    expect(plan.newDesigns).toHaveLength(1)
    expect(plan.newProducts).toHaveLength(7)
  })

  it('never adds an order twice: a second run plans nothing', () => {
    const first = planOrderStock([order()], [], [chelsea], opts())
    const again = planOrderStock([order()], first.newProducts, [chelsea], opts())
    expect(again.newProducts).toEqual([])
    expect(again.promoted).toEqual([])
    expect(again.alreadyInStock).toEqual(['3078293231286606'])
  })

  it('treats hand-entered units whose note names the order as already there, and moves them from Zamówione to W magazynie', () => {
    const hand = Array.from({ length: 5 }, (_, i) =>
      unit({ id: `h${i}`, designId: 'dChelsea', sizeLabel: '42', status: 'incoming', notes: 'zamówienie 3078293231286606' }),
    )
    const plan = planOrderStock([order()], hand, [chelsea], opts())
    expect(plan.newProducts).toEqual([])
    expect(plan.promoted.map((p) => [p.id, p.status])).toEqual(hand.map((h) => [h.id, 'in_stock']))
  })

  it('completes a partly entered order: 1 of 5 pairs there (no size given), the other 4 added', () => {
    const one = unit({ id: 'h1', designId: 'dChelsea', status: 'in_stock', notes: 'AliExpress 3078293231286606' })
    const plan = planOrderStock([order()], [one], [chelsea], opts())
    expect(plan.newProducts).toHaveLength(4)
    expect(plan.promoted).toEqual([])
  })

  it('promotes hand-entered Zamówione pairs of the same model and size even without the order number, instead of doubling them', () => {
    const hand = Array.from({ length: 3 }, (_, i) =>
      unit({ id: `h${i}`, designId: 'dChelsea', sizeLabel: '42', status: 'incoming' }),
    )
    const otherSize = unit({ id: 'x', designId: 'dChelsea', sizeLabel: '43', status: 'incoming' })
    const plan = planOrderStock([order()], [...hand, otherSize], [chelsea], opts())
    expect(plan.promoted.map((p) => p.id)).toEqual(['h0', 'h1', 'h2'])
    for (const p of plan.promoted) expect(p.notes).toContain('3078293231286606')
    expect(plan.newProducts).toHaveLength(2)
    // A second run sees all 5 and does nothing.
    const after = [...plan.promoted, otherSize, ...plan.newProducts]
    const again = planOrderStock([order()], after, [chelsea], opts())
    expect(again.newProducts).toEqual([])
    expect(again.promoted).toEqual([])
  })

  it('counts the same order number twice in one file once', () => {
    const plan = planOrderStock([order(), order()], [], [chelsea], opts())
    expect(plan.newProducts).toHaveLength(5)
    expect(plan.alreadyInStock).toEqual(['3078293231286606'])
  })

  it('reports an order as missing until its units exist, and as still incoming until they arrive', () => {
    const A = [{ orderNo: '3078293231286606', units: 5 }]
    expect(orderStockStatus(A, [])).toEqual({ missing: ['3078293231286606'], short: [], stillIncoming: [] })
    const incoming = Array.from({ length: 5 }, (_, i) => unit({ id: `i${i}`, notes: 'AliExpress 3078293231286606', status: 'incoming' }))
    expect(orderStockStatus(A, incoming).stillIncoming).toEqual(['3078293231286606'])
    expect(orderStockStatus(A, incoming.slice(0, 1).map((p) => ({ ...p, status: 'in_stock' as const }))).short).toEqual([
      '3078293231286606',
    ])
    const added = planOrderStock([order()], [], [chelsea], opts()).newProducts
    expect(orderStockStatus(A, added)).toEqual({ missing: [], short: [], stillIncoming: [] })
  })

  it('reads a size written differently ("EU 42") as the same size, never doubling the order', () => {
    const hand = Array.from({ length: 5 }, (_, i) =>
      unit({ id: `h${i}`, designId: 'dChelsea', sizeLabel: 'EU 42', status: 'incoming', notes: 'AliExpress 3078293231286606' }),
    )
    const plan = planOrderStock([order()], hand, [chelsea], opts())
    expect(plan.newProducts).toEqual([])
    expect(plan.promoted).toHaveLength(5)
  })

  it("never claims another order's hand entries, whatever words its note uses", () => {
    const otherOrder = Array.from({ length: 2 }, (_, i) =>
      unit({ id: `b${i}`, designId: 'dChelsea', sizeLabel: '42', status: 'incoming', notes: 'zamówienie 2222222222222222' }),
    )
    const plan = planOrderStock([order()], otherOrder, [chelsea], opts())
    expect(plan.promoted).toEqual([])
    expect(plan.newProducts).toHaveLength(5)
  })

  it('refuses anything that is not an order number instead of matching every unit', () => {
    const anyUnit = unit({ id: 'z', designId: 'dChelsea', status: 'incoming' })
    expect(() => planOrderStock([order({ orderNo: 'ABC' })], [anyUnit], [chelsea], opts())).toThrow(/ABC/)
    expect(() => orderStockStatus([{ orderNo: '' }], [anyUnit])).toThrow()
  })

  it('still claims an untagged hand entry whose note holds a tracking number', () => {
    const hand = Array.from({ length: 2 }, (_, i) =>
      unit({ id: `t${i}`, designId: 'dChelsea', sizeLabel: '42', status: 'incoming', notes: 'przesyłka LP00123456789CN' }),
    )
    const plan = planOrderStock([order()], hand, [chelsea], opts())
    expect(plan.promoted).toHaveLength(2)
    expect(plan.newProducts).toHaveLength(3)
  })

  it('keeps the exact total when hand entries without a price are promoted', () => {
    const hand = Array.from({ length: 3 }, (_, i) => unit({ id: `h${i}`, designId: 'dChelsea', sizeLabel: '42', status: 'incoming' }))
    const plan = planOrderStock([order({ total: 100.01 })], hand, [chelsea], opts())
    const cents = [...plan.promoted, ...plan.newProducts].reduce((s, p) => s + Math.round((p.purchasePrice ?? 0) * 100), 0)
    expect(cents).toBe(10001)
  })

  it('is never treated as a throw-away import by "Wyczyść zaimportowane"', async () => {
    const { isImportedProduct } = await import('@/db/db')
    const [fromOrder] = planOrderStock([order()], [], [chelsea], opts()).newProducts
    expect(isImportedProduct(fromOrder)).toBe(false)
    expect(isImportedProduct(unit({ importKey: 'csv:abc' }))).toBe(true)
  })

  it('refuses a model id that is not in Magazyn rather than inventing one', () => {
    expect(() => planOrderStock([order({ designId: 'nope' })], [], [chelsea], opts())).toThrow(/nope/)
  })
})

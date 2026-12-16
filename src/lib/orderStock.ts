// Delivered supplier orders (AliExpress) → Magazyn records, idempotently.
// Pure planning: given the orders that arrived and the current stock, it says which units to add,
// which "Zamówione" units to move to "W magazynie", and which orders are already fully in stock.
// Writing is the caller's job (scripts/stock.ts over /api/sync).

import type { Design, Product } from '@/db/types'
import { DEFAULT_CONDITION } from './constants.ts'

export interface OrderLine {
  size: string
  qty: number
}

export interface DeliveredOrder {
  /** Supplier's order number (AliExpress "Numer referencyjny"). */
  orderNo: string
  /** YYYY-MM-DD. */
  orderedAt: string
  /** YYYY-MM-DD; absent when only "Ukończony" is known. */
  deliveredAt?: string
  store?: string
  /** Product title as on the order. */
  title: string
  variant?: string
  itemUrl?: string
  /** Everything paid for the order, shipping included (PLN). */
  total: number
  lines: OrderLine[]
  /** Model to put the units under; else matched by exact title, else a new model is planned. */
  designId?: string
  color?: string
  /** Image already uploaded for a new model (its id). */
  photoId?: string
}

export interface StockPlan {
  newDesigns: Design[]
  newProducts: Product[]
  /** Existing units of these orders still "incoming", now "in_stock". */
  promoted: Product[]
  /** Orders with nothing left to do. */
  alreadyInStock: string[]
}

export const importKeyFor = (orderNo: string, size: string, n: number) => `aliexpress:${orderNo}:${size}:${n}`

/**
 * Landed cost per unit: the order total split evenly, in grosze, with the rounding remainder
 * on the first units so the units always add up to the total exactly.
 */
export function unitCosts(total: number, units: number): number[] {
  if (units <= 0) return []
  const cents = Math.round(total * 100)
  const base = Math.floor(cents / units)
  const extra = cents - base * units
  return Array.from({ length: units }, (_, i) => (base + (i < extra ? 1 : 0)) / 100)
}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

/** Units already standing for this order: by our import key, or a hand entry whose note names the order. */
function unitsOfOrder(orderNo: string, products: Product[]): Product[] {
  const prefix = `aliexpress:${orderNo}:`
  return products.filter((p) => p.importKey?.startsWith(prefix) || (p.notes ?? '').includes(orderNo))
}

/**
 * Whether these delivered orders stand in Magazyn: `missing` has no unit at all,
 * `stillIncoming` has units still marked "Zamówione".
 */
export function orderStockStatus(orderNos: string[], products: Product[]) {
  const missing: string[] = []
  const stillIncoming: string[] = []
  for (const no of orderNos) {
    const units = unitsOfOrder(no, products)
    if (units.length === 0) missing.push(no)
    else if (units.some((p) => p.status === 'incoming')) stillIncoming.push(no)
  }
  return { missing, stillIncoming }
}

function noteFor(o: DeliveredOrder): string {
  return [
    `AliExpress ${o.orderNo}`,
    `zamówione ${o.orderedAt}`,
    o.deliveredAt ? `dostarczone ${o.deliveredAt}` : 'dostarczone',
    o.store,
    o.itemUrl,
  ]
    .filter(Boolean)
    .join(' · ')
}

export function planOrderStock(
  orders: DeliveredOrder[],
  products: Product[],
  designs: Design[],
  opts: { now: number; newId: () => string },
): StockPlan {
  const plan: StockPlan = { newDesigns: [], newProducts: [], promoted: [], alreadyInStock: [] }
  const allDesigns = [...designs]

  for (const o of orders) {
    const units = o.lines.reduce((n, l) => n + l.qty, 0)
    const existing = unitsOfOrder(o.orderNo, products)

    if (existing.length > 0) {
      // Entered before (by hand or an earlier run): never add twice, only say it arrived.
      const incoming = existing.filter((p) => p.status === 'incoming')
      for (const p of incoming) plan.promoted.push({ ...p, status: 'in_stock', updatedAt: opts.now })
      if (incoming.length === 0) plan.alreadyInStock.push(o.orderNo)
      continue
    }

    let design = o.designId
      ? allDesigns.find((d) => d.id === o.designId)
      : allDesigns.find((d) => norm(d.name) === norm(o.title))
    if (o.designId && !design) throw new Error(`model ${o.designId} (order ${o.orderNo}) not in Magazyn`)
    if (!design) {
      design = {
        id: opts.newId(),
        name: o.title,
        color: o.color,
        tags: [],
        photoIds: o.photoId ? [o.photoId] : [],
        generatedPhotoIds: [],
        descriptions: [],
        createdAt: opts.now,
        updatedAt: opts.now,
      }
      allDesigns.push(design)
      plan.newDesigns.push(design)
    }

    const costs = unitCosts(o.total, units)
    const note = noteFor(o)
    let i = 0
    for (const line of o.lines) {
      for (let n = 1; n <= line.qty; n++) {
        plan.newProducts.push({
          id: opts.newId(),
          // Units of a model read name, brand and photos from the model; their own stay empty.
          name: '',
          sizeLabel: line.size,
          condition: DEFAULT_CONDITION,
          purchasePrice: costs[i++],
          currency: 'PLN',
          quantity: 1,
          status: 'in_stock',
          designId: design.id,
          photoIds: [],
          generatedPhotoIds: [],
          descriptions: [],
          tags: [],
          notes: note,
          importKey: importKeyFor(o.orderNo, line.size, n),
          createdAt: opts.now,
          updatedAt: opts.now,
        })
      }
    }
  }
  return plan
}

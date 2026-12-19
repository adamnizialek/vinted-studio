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

/** Import keys of units added from delivered orders; see isImportedProduct in db.ts. */
export const ORDER_IMPORT_PREFIX = 'aliexpress:'

export const importKeyFor = (orderNo: string, size: string, n: number) =>
  `${ORDER_IMPORT_PREFIX}${orderNo}:${size}:${n}`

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
  const prefix = `${ORDER_IMPORT_PREFIX}${orderNo}:`
  assertOrderNo(orderNo)
  // The number as a whole digit run, never digits inside a longer number or a date.
  const named = new RegExp(`(^|\\D)${orderNo}(\\D|$)`)
  return products.filter((p) => p.importKey?.startsWith(prefix) || named.test(p.notes ?? ''))
}

/** An order number is a run of 10+ digits; anything else would match unrelated notes, so refuse it. */
export function assertOrderNo(orderNo: string): void {
  if (!/^\d{10,}$/.test(orderNo)) throw new Error(`not an order number: "${orderNo}"`)
}

/** Size key: trimmed, case- and space-insensitive, "EU" prefix dropped ("42", " 42", "eu 42" → "42"). */
export const sizeKeyOf = (s: string | undefined) =>
  (s ?? '').trim().toLowerCase().replace(/\s+/g, '').replace(/^eu/, '')

/** A note naming some supplier order (AliExpress numbers are 16 digits; tracking and phone numbers
 *  are shorter): such a unit belongs to that order. */
const namesAnOrder = (notes: string | undefined) => /(^|\D)\d{15,}(\D|$)/.test(notes ?? '')

/**
 * Whether these delivered orders stand in Magazyn. Each entry is an order number, optionally with
 * the units ordered (`{ orderNo, units }`): `missing` has no unit at all, `short` fewer than ordered,
 * `stillIncoming` has units still marked "Zamówione".
 */
export function orderStockStatus(orders: { orderNo: string; units?: number }[], products: Product[]) {
  const missing: string[] = []
  const short: string[] = []
  const stillIncoming: string[] = []
  for (const { orderNo, units: ordered } of orders) {
    const units = unitsOfOrder(orderNo, products)
    if (units.length === 0) missing.push(orderNo)
    else if (ordered != null && units.length < ordered) short.push(orderNo)
    else if (units.some((p) => p.status === 'incoming')) stillIncoming.push(orderNo)
  }
  return { missing, short, stillIncoming }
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
  // Current view of each unit: planned promotions replace the stored row, planned units join it,
  // so a repeated order number in one run is seen as already there.
  const current = new Map(products.map((p) => [p.id, p]))
  const promote = (p: Product, note?: string) => {
    const next: Product = {
      ...p,
      status: 'in_stock',
      notes: note && !(p.notes ?? '').includes(note) ? [p.notes, note].filter(Boolean).join('\n') : p.notes,
      updatedAt: opts.now,
    }
    current.set(p.id, next)
    const i = plan.promoted.findIndex((x) => x.id === p.id)
    if (i >= 0) plan.promoted[i] = next
    else plan.promoted.push(next)
  }

  for (const o of orders) {
    const before = plan.newProducts.length + plan.promoted.length
    const ofOrder = unitsOfOrder(o.orderNo, [...current.values()])
    // Units of this order still "Zamówione": they arrived.
    for (const p of ofOrder) if (p.status === 'incoming') promote(p)

    let design = o.designId
      ? allDesigns.find((d) => d.id === o.designId)
      : (allDesigns.find((d) => d.id === ofOrder.find((p) => p.designId)?.designId) ??
        allDesigns.find((d) => norm(d.name) === norm(o.title)))
    if (o.designId && !design) throw new Error(`model ${o.designId} (order ${o.orderNo}) not in Magazyn`)

    const units = o.lines.reduce((n, l) => n + l.qty, 0)
    const costs = unitCosts(o.total, units)
    const note = noteFor(o)
    let costAt = 0
    // Units of this order with no size, or a size matching none of its lines, count towards its
    // lines in order, so the order never ends up with more units than it had.
    const lineKeys = new Set(o.lines.map((l) => sizeKeyOf(l.size)))
    let unplaced = ofOrder.filter((p) => !lineKeys.has(sizeKeyOf(p.sizeLabel))).length
    for (const line of o.lines) {
      const lineCosts = costs.slice(costAt, costAt + line.qty)
      costAt += line.qty
      const key = sizeKeyOf(line.size)
      const sized = ofOrder.filter((p) => sizeKeyOf(p.sizeLabel) === key).length
      const fromUnplaced = Math.min(unplaced, Math.max(0, line.qty - sized))
      unplaced -= fromUnplaced
      const have = sized + fromUnplaced
      let need = line.qty - have
      if (need <= 0) continue

      // Hand entries of this model and size marked "Zamówione" that name no order are these
      // pairs: move them to "W magazynie" (and name this order) instead of adding twice.
      if (design) {
        const handIncoming = [...current.values()].filter(
          (p) =>
            p.designId === design!.id &&
            sizeKeyOf(p.sizeLabel) === key &&
            p.status === 'incoming' &&
            !p.importKey?.startsWith(ORDER_IMPORT_PREFIX) &&
            !namesAnOrder(p.notes),
        )
        for (const p of handIncoming.slice(0, need)) {
          promote({ ...p, purchasePrice: p.purchasePrice ?? lineCosts[line.qty - need] }, note)
          need--
        }
      }
      if (need <= 0) continue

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
      for (let k = 0; k < need; k++) {
        const n = line.qty - need + k + 1
        const unit: Product = {
          id: opts.newId(),
          // Units of a model read name, brand and photos from the model; their own stay empty.
          name: '',
          sizeLabel: line.size,
          condition: DEFAULT_CONDITION,
          purchasePrice: lineCosts[n - 1],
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
        }
        current.set(unit.id, unit)
        plan.newProducts.push(unit)
      }
    }
    if (plan.newProducts.length + plan.promoted.length === before) plan.alreadyInStock.push(o.orderNo)
  }
  return plan
}

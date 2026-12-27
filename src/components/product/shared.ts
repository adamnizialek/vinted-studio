import type { Product, ProductStatus } from '@/db/types'
import { statusChangePatch } from '@/lib/productActions'

export type UpdateFn = (patch: Partial<Product> | ((prev: Product) => Partial<Product>)) => void

/** Zmiana statusu, która przy wejściu w 'listed' stempluje listedAt (cykl życia oferty). */
export function changeStatus(prev: Product, next: ProductStatus, update: UpdateFn) {
  update(statusChangePatch(prev.status, next, Date.now()))
}

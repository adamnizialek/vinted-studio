import type { Account, Design, Product } from '@/db/types'
import { passesInventoryFilter, type InventoryFilter } from '@/lib/inventoryFilter'
import { effectiveListings, listedAccountIds } from '@/lib/listing'
import { money } from '@/lib/format'

/** Karta w Magazynie: pojedynczy produkt albo model z jego rozmiarami. */
export type DisplayItem =
  | { kind: 'single'; product: Product }
  | { kind: 'design'; design: Design; members: Product[]; allMembers: Product[]; cover?: string }

/**
 * Produkty modelu (istniejącego) łączymy w jedną kartę, reszta to karty pojedyncze.
 * Stabilne sortowanie po createdAt malejąco (model: createdAt modelu).
 */
export function inventoryItems(products: Product[], designsById: Map<string, Design>): DisplayItem[] {
  const groups = new Map<string, Product[]>()
  const singles: Product[] = []
  for (const p of products) {
    if (p.designId && designsById.has(p.designId)) {
      const arr = groups.get(p.designId)
      if (arr) arr.push(p)
      else groups.set(p.designId, [p])
    } else {
      singles.push(p)
    }
  }
  const out: DisplayItem[] = singles.map((product) => ({ kind: 'single', product }))
  // Model bez rozmiarów (usunięto ostatni) nadal jest w Magazynie — ze zdjęciami i opisami.
  for (const d of designsById.values()) if (!groups.has(d.id)) groups.set(d.id, [])
  for (const [designId, members] of groups) {
    const design = designsById.get(designId)!
    out.push({
      kind: 'design',
      design,
      members,
      allMembers: members,
      cover: design.photoIds[0] ?? design.generatedPhotoIds[0],
    })
  }
  return out.sort((a, b) => {
    const ca = a.kind === 'single' ? a.product.createdAt : a.design.createdAt
    const cb = b.kind === 'single' ? b.product.createdAt : b.design.createdAt
    return cb - ca
  })
}

/** Karty pasujące do wyszukiwania i filtrów statusu/konta. */
export function filterInventoryItems(items: DisplayItem[], q: string, f: InventoryFilter): DisplayItem[] {
  const needle = q.trim().toLowerCase()
  const matchesText = (p: Product) =>
    [p.name, p.brand, p.category, p.sizeLabel, ...p.tags]
      .filter(Boolean)
      .some((s) => s!.toLowerCase().includes(needle))

  const out: DisplayItem[] = []
  for (const it of items) {
    if (it.kind === 'single') {
      const p = it.product
      if (!passesInventoryFilter(p, f)) continue
      if (needle && !matchesText(p)) continue
      out.push(it)
      continue
    }
    // Narrow the model to the sizes that pass the filter — so a sold size drops
    // out of the default view and the card's count/price/summary reflect only
    // what's actually in the magazine. Hide the whole model if nothing remains.
    const { design, members } = it
    const shown = members.filter((m) => passesInventoryFilter(m, f, design.listings))
    // Pusty model (bez rozmiarów) widać w domyślnym widoku — inaczej nie byłoby do niego drogi.
    const emptyShown = members.length === 0 && f.status === 'all' && f.accountId === 'all'
    if (shown.length === 0 && !emptyShown) continue
    if (needle) {
      const designText = [design.name, design.brand, design.category, ...design.tags]
        .filter(Boolean)
        .some((s) => s!.toLowerCase().includes(needle))
      const sizeText = shown.some((m) => (m.sizeLabel ?? '').toLowerCase().includes(needle))
      if (!designText && !sizeText) continue
    }
    out.push({ ...it, members: shown, allMembers: it.members })
  }
  return out
}

/** Liczba produktów w każdym statusie (do podtytułu Magazynu). */
export function statusCounts(products: Product[]): Record<string, number> {
  const c: Record<string, number> = {}
  for (const p of products) c[p.status] = (c[p.status] ?? 0) + 1
  return c
}

/** Zaznacz / odznacz id — nowy zbiór, wejściowy zostaje nietknięty. */
export function toggleInSet(set: Set<string>, id: string): Set<string> {
  const next = new Set(set)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

/** Model docelowy jest jeden naraz: kliknięcie wybranego go odznacza. */
export function toggleTarget(current: string | null, id: string): string | null {
  return current === id ? null : id
}

/** Cena karty modelu: jedna cena albo przedział „min – max"; „—" bez cen. */
export function priceRangeText(members: Product[]): string {
  const prices = members.map((m) => m.listingPrice).filter((n): n is number => n != null)
  const currency = members[0]?.currency ?? 'PLN'
  return prices.length === 0
    ? '—'
    : Math.min(...prices) === Math.max(...prices)
      ? money(Math.min(...prices), currency)
      : `${money(Math.min(...prices), currency)} – ${money(Math.max(...prices), currency)}`
}

/** Konta, na których wisi którykolwiek rozmiar modelu — w kolejności `accounts`. */
export function designListedOn(design: Design, allMembers: Product[], accounts: Account[]): Account[] {
  const listings = effectiveListings(design.listings, allMembers)
  const listedIds = new Set(allMembers.flatMap((m) => listedAccountIds(m, listings)))
  return accounts.filter((a) => listedIds.has(a.id))
}

/** Cały model jeszcze w drodze — przygaszony jak pojedyncza zamówiona sztuka. */
export function allIncoming(allMembers: Product[]): boolean {
  return allMembers.length > 0 && allMembers.every((m) => m.status === 'incoming')
}

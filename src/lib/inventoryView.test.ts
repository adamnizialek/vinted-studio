import { describe, it, expect } from 'vitest'
import type { Account, Design, Product } from '@/db/types'
import { money } from './format'
import {
  allIncoming,
  designListedOn,
  filterInventoryItems,
  inventoryItems,
  priceRangeText,
  statusCounts,
  toggleInSet,
  toggleTarget,
  type DisplayItem,
} from './inventoryView'

const product = (id: string, over: Partial<Product> = {}): Product => ({
  id,
  name: id,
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

const design = (id: string, over: Partial<Design> = {}): Design => ({
  id,
  name: id,
  tags: [],
  photoIds: [],
  generatedPhotoIds: [],
  descriptions: [],
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

const acc = (id: string): Account => ({ id, name: id, color: '#000', createdAt: 1, updatedAt: 1 })

const byId = (...ds: Design[]) => new Map(ds.map((d) => [d.id, d]))
const keys = (items: DisplayItem[]) =>
  items.map((it) => (it.kind === 'single' ? it.product.id : `${it.design.id}:${it.members.map((m) => m.id).join(',')}`))

describe('inventoryItems', () => {
  it('groups members of existing models and sorts newest first', () => {
    const d = design('d', { createdAt: 5, photoIds: ['ph1'], generatedPhotoIds: ['gen1'] })
    const items = inventoryItems(
      [
        product('old', { createdAt: 1 }),
        product('m1', { designId: 'd', createdAt: 9 }),
        product('new', { createdAt: 10 }),
        product('m2', { designId: 'd', createdAt: 2 }),
        // Model usunięty (np. w innej karcie) — sztuka wraca jako pojedyncza karta.
        product('orphan', { designId: 'gone', createdAt: 3 }),
      ],
      byId(d),
    )
    expect(keys(items)).toEqual(['new', 'd:m1,m2', 'orphan', 'old'])
    const card = items[1]
    expect(card.kind === 'design' && card.cover).toBe('ph1')
    expect(card.kind === 'design' && card.allMembers).toBe(card.kind === 'design' && card.members)
  })

  it('uses the first AI photo as the cover when the model has no originals', () => {
    const [card] = inventoryItems([product('m', { designId: 'd' })], byId(design('d', { generatedPhotoIds: ['g'] })))
    expect(card.kind === 'design' && card.cover).toBe('g')
  })
})

describe('filterInventoryItems', () => {
  const d = design('d', { name: 'Kurtka', brand: 'Zara', tags: ['zima'] })
  const items = inventoryItems(
    [
      product('jeans', { name: 'Jeansy', brand: 'Levis', sizeLabel: 'M', tags: ['denim'], createdAt: 3 }),
      product('sold', { name: 'Sprzedane', status: 'sold', createdAt: 2 }),
      product('k-s', { designId: 'd', sizeLabel: 'XS', accountId: 'a1' }),
      product('k-l', { designId: 'd', sizeLabel: 'XL', status: 'sold', accountId: 'a2' }),
    ],
    byId(d),
  )
  const all = { status: 'all', accountId: 'all' } as const

  it('hides sold items in the default view and narrows models to the remaining sizes', () => {
    const out = filterInventoryItems(items, '', all)
    expect(keys(out)).toEqual(['jeans', 'd:k-s'])
    const card = out[1]
    expect(card.kind === 'design' && card.allMembers.map((m) => m.id)).toEqual(['k-s', 'k-l'])
  })

  it('shows sold items under the „Sprzedane" filter', () => {
    expect(keys(filterInventoryItems(items, '', { status: 'sold', accountId: 'all' }))).toEqual(['sold', 'd:k-l'])
  })

  it('filters by account and drops a model with no size left', () => {
    expect(keys(filterInventoryItems(items, '', { status: 'all', accountId: 'a1' }))).toEqual(['d:k-s'])
    expect(keys(filterInventoryItems(items, '', { status: 'all', accountId: 'a2' }))).toEqual([])
  })

  it('searches name, brand, size and tags case-insensitively, trimming the query', () => {
    expect(keys(filterInventoryItems(items, '  LEVIS ', all))).toEqual(['jeans'])
    expect(keys(filterInventoryItems(items, 'denim', all))).toEqual(['jeans'])
    expect(keys(filterInventoryItems(items, 'zima', all))).toEqual(['d:k-s'])
    expect(keys(filterInventoryItems(items, 'kurt', all))).toEqual(['d:k-s'])
    expect(keys(filterInventoryItems(items, 'xs', all))).toEqual(['d:k-s'])
    // Rozmiar XL jest sprzedany — w domyślnym widoku nie pasuje do wyszukiwania.
    expect(keys(filterInventoryItems(items, 'xl', all))).toEqual([])
    expect(keys(filterInventoryItems(items, 'xl', { status: 'sold', accountId: 'all' }))).toEqual(['d:k-l'])
    expect(filterInventoryItems(items, 'nic takiego', all)).toEqual([])
  })
})

describe('statusCounts', () => {
  it('counts products per status', () => {
    expect(
      statusCounts([product('a'), product('b'), product('c', { status: 'listed' }), product('d', { status: 'sold' })]),
    ).toEqual({ in_stock: 2, listed: 1, sold: 1 })
  })
})

describe('selection', () => {
  it('toggleInSet adds and removes without mutating the input', () => {
    const start = new Set(['a'])
    const added = toggleInSet(start, 'b')
    expect([...added]).toEqual(['a', 'b'])
    expect([...toggleInSet(added, 'a')]).toEqual(['b'])
    expect([...start]).toEqual(['a'])
  })

  it('toggleTarget picks one model at a time and unpicks the current one', () => {
    expect(toggleTarget(null, 'd1')).toBe('d1')
    expect(toggleTarget('d1', 'd2')).toBe('d2')
    expect(toggleTarget('d2', 'd2')).toBeNull()
  })
})

describe('design card', () => {
  it('priceRangeText shows a single price, a range or a dash', () => {
    expect(priceRangeText([])).toBe('—')
    expect(priceRangeText([product('a')])).toBe('—')
    expect(priceRangeText([product('a', { listingPrice: 50 }), product('b', { listingPrice: 50 })])).toBe(money(50, 'PLN'))
    expect(priceRangeText([product('a', { listingPrice: 80 }), product('b', { listingPrice: 40 })])).toBe(
      `${money(40, 'PLN')} – ${money(80, 'PLN')}`,
    )
  })

  it('designListedOn lists accounts with any listed size, in account order', () => {
    const accounts = [acc('a1'), acc('a2'), acc('a3')]
    const members = [
      product('m1', { status: 'listed', accountId: 'a3' }),
      product('m2', { status: 'listed', accountId: 'a1' }),
      product('m3', { accountId: 'a2' }),
    ]
    expect(designListedOn(design('d', { listings: [] }), members, accounts).map((a) => a.id)).toEqual(['a1', 'a3'])
  })

  it('allIncoming is true only for a non-empty model fully on its way', () => {
    expect(allIncoming([])).toBe(false)
    expect(allIncoming([product('a', { status: 'incoming' })])).toBe(true)
    expect(allIncoming([product('a', { status: 'incoming' }), product('b')])).toBe(false)
  })
})

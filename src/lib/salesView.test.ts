import { describe, it, expect } from 'vitest'
import type { Account, Expense, Product, Sale } from '@/db/types'
import { periodRange } from './salesRecord'
import { salesView, type SalesViewInput } from './salesView'

/** Lokalne południe danego dnia — spójnie z dateFromInput w aplikacji. */
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime()
const NOW = at(2026, 11, 15)

const sale = (id: string, over: Partial<Sale> = {}): Sale => ({
  id,
  productName: 'Spodnie',
  salePrice: 100,
  currency: 'PLN',
  quantity: 1,
  status: 'completed',
  soldAt: at(2026, 11, 10),
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

const expense = (id: string, over: Partial<Expense> = {}): Expense => ({
  id,
  kind: 'boost',
  description: 'Podbicie',
  amount: 5,
  currency: 'PLN',
  incurredAt: at(2026, 11, 10),
  source: 'manual',
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

const product = (id: string, over: Partial<Product> = {}): Product => ({
  id,
  name: id,
  condition: 'nowy_bez_metki',
  currency: 'PLN',
  quantity: 1,
  status: 'in_stock',
  purchasePrice: 10,
  photoIds: [],
  generatedPhotoIds: [],
  descriptions: [],
  tags: [],
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

const acc = (id: string, over: Partial<Account> = {}): Account => ({
  id,
  name: id,
  color: '#000',
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

// Ania ma dwa konta (a1, a2) — wspólny widok osoby; b1 to konto bez właściciela.
const accounts = [acc('a1', { owner: 'Ania' }), acc('a2', { owner: 'ania ' }), acc('b1')]
const sales = [
  sale('s-a1', { accountId: 'a1', salePrice: 100 }),
  sale('s-a2', { accountId: 'a2', salePrice: 200 }),
  sale('s-b1', { accountId: 'b1', salePrice: 50 }),
  sale('s-none', { salePrice: 10 }),
  // Poprzedni kwartał — poza limitem kwartalnym i poza okresem „ten miesiąc".
  sale('s-old', { accountId: 'a1', salePrice: 1000, soldAt: at(2026, 8, 1) }),
]
const expenses = [
  expense('e-a1', { accountId: 'a1', amount: 7 }),
  expense('e-b1', { accountId: 'b1', amount: 3 }),
  expense('e-old', { accountId: 'a1', amount: 100, incurredAt: at(2026, 8, 1) }),
]
const products = [
  product('p-a2', { accountId: 'a2', purchasePrice: 20 }),
  product('p-b1', { accountId: 'b1', purchasePrice: 30 }),
  product('p-none', { purchasePrice: 40 }),
]

const view = (over: Partial<SalesViewInput> = {}) =>
  salesView({ sales, expenses, products, accounts, chosenView: 'all', range: {}, now: NOW, ...over })
const ids = (list: { id: string }[]) => list.map((x) => x.id).sort()

describe('salesView', () => {
  it('„Wspólna" shows everything, including entries without an account, and has no limit', () => {
    const v = view()
    expect(v.view).toBe('all')
    expect(v.viewIds).toBeNull()
    expect(v.viewPerson).toBeUndefined()
    expect(v.viewAccount).toBeUndefined()
    expect(ids(v.filtered)).toEqual(['s-a1', 's-a2', 's-b1', 's-none', 's-old'])
    expect(ids(v.filteredExpenses)).toEqual(['e-a1', 'e-b1', 'e-old'])
    expect(ids(v.filteredProducts)).toEqual(['p-a2', 'p-b1', 'p-none'])
    expect(v.stats.revenue).toBe(1360)
    expect(v.stats.inventoryCost).toBe(90)
    expect(v.limitPerson).toBeUndefined()
    expect(v.limitRevenue).toBe(0)
  })

  it('groups accounts into people in account order', () => {
    const v = view()
    expect(v.persons.map((p) => [p.key, p.accounts.map((a) => a.id)])).toEqual([
      ['owner:ania', ['a1', 'a2']],
      ['account:b1', ['b1']],
    ])
  })

  it('a person view sums all of the person’s accounts', () => {
    const v = view({ chosenView: 'owner:ania' })
    expect(v.view).toBe('owner:ania')
    expect(v.viewPerson?.name).toBe('Ania')
    expect(v.viewAccount).toBeUndefined()
    expect([...v.viewIds!].sort()).toEqual(['a1', 'a2'])
    expect(ids(v.filtered)).toEqual(['s-a1', 's-a2', 's-old'])
    expect(ids(v.filteredExpenses)).toEqual(['e-a1', 'e-old'])
    expect(ids(v.filteredProducts)).toEqual(['p-a2'])
    expect(v.limitPerson).toBe(v.viewPerson)
    // Tylko bieżący kwartał: s-old (sierpień) się nie liczy.
    expect(v.limitRevenue).toBe(300)
  })

  it('an account view shows that account, but the limit is its whole person’s', () => {
    const v = view({ chosenView: 'a1' })
    expect(v.view).toBe('a1')
    expect(v.viewPerson).toBeUndefined()
    expect(v.viewAccount?.id).toBe('a1')
    expect([...v.viewIds!]).toEqual(['a1'])
    expect(ids(v.filtered)).toEqual(['s-a1', 's-old'])
    expect(ids(v.filteredProducts)).toEqual([])
    expect(v.limitPerson?.key).toBe('owner:ania')
    expect(v.limitRevenue).toBe(300)
  })

  it('an account without an owner is its own person', () => {
    const v = view({ chosenView: 'b1' })
    expect(ids(v.filtered)).toEqual(['s-b1'])
    expect(v.limitPerson?.key).toBe('account:b1')
    expect(v.limitRevenue).toBe(50)
  })

  it('a deleted account or a person no longer shared falls back to „Wspólna"', () => {
    expect(view({ chosenView: 'gone' }).view).toBe('all')
    const split = view({ chosenView: 'owner:ania', accounts: [acc('a1', { owner: 'Ania' }), acc('b1')] })
    expect(split.view).toBe('all')
    expect(split.viewIds).toBeNull()
    expect(split.filtered).toHaveLength(sales.length)
    expect(split.limitPerson).toBeUndefined()
  })

  it('filters sales and expenses by the period, but not stock or the quarterly limit', () => {
    const v = view({ chosenView: 'a1', range: periodRange('month', NOW) })
    expect(ids(v.filtered)).toEqual(['s-a1'])
    expect(ids(v.filteredExpenses)).toEqual(['e-a1'])
    const all = view({ range: periodRange('month', NOW) })
    expect(ids(all.filtered)).toEqual(['s-a1', 's-a2', 's-b1', 's-none'])
    expect(ids(all.filteredProducts)).toEqual(['p-a2', 'p-b1', 'p-none'])
    expect(all.stats).toMatchObject({ revenue: 360, inventoryCost: 90 })
    const lastQuarter = view({ chosenView: 'a1', range: periodRange('lastQuarter', NOW) })
    expect(ids(lastQuarter.filtered)).toEqual(['s-old'])
    expect(lastQuarter.limitRevenue).toBe(300)
  })

  it('ranks top products from the filtered sales only', () => {
    const v = view({ chosenView: 'b1' })
    expect(v.top).toHaveLength(1)
    expect(v.top[0]).toMatchObject({ name: 'Spodnie', units: 1, revenue: 50 })
  })
})

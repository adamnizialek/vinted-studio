import { describe, it, expect } from 'vitest'
import { asDesignMember, mergeDescriptions } from './designMember'
import type { Product, SavedDescription } from './types'

const product = (over: Partial<Product> = {}): Product => ({
  id: 'p1',
  name: 'Sukienka',
  brand: 'Zara',
  color: 'czarny',
  material: 'bawełna',
  category: 'sukienki',
  sizeLabel: 'M',
  condition: 'dobry',
  listingPrice: 59,
  purchasePrice: 20,
  currency: 'PLN',
  quantity: 1,
  status: 'listed',
  accountId: 'acc-1',
  photoIds: ['img-1'],
  generatedPhotoIds: ['gen-1'],
  coverImageId: 'img-1',
  descriptions: [desc('d1', true)],
  tags: ['lato'],
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

function desc(id: string, active = false, text = `tekst ${id}`): SavedDescription {
  return { id, styleId: 's', styleLabel: 'S', text, active, createdAt: 1 }
}

describe('asDesignMember', () => {
  it('czyści pola wspólne, ustawia designId i updatedAt', () => {
    const m = asDesignMember(product(), 'design-1', 999)
    expect(m).toMatchObject({
      id: 'p1',
      designId: 'design-1',
      name: '',
      tags: [],
      photoIds: [],
      generatedPhotoIds: [],
      descriptions: [],
      updatedAt: 999,
    })
    expect(m.brand).toBeUndefined()
    expect(m.color).toBeUndefined()
    expect(m.material).toBeUndefined()
    expect(m.category).toBeUndefined()
    expect(m.coverImageId).toBeUndefined()
  })

  it('zostawia pola per-size bez zmian', () => {
    const m = asDesignMember(product(), 'design-1', 999)
    expect(m).toMatchObject({
      sizeLabel: 'M',
      condition: 'dobry',
      listingPrice: 59,
      purchasePrice: 20,
      currency: 'PLN',
      quantity: 1,
      status: 'listed',
      accountId: 'acc-1',
      createdAt: 1,
    })
  })

  it('nie mutuje wejścia', () => {
    const p = product()
    asDesignMember(p, 'design-1', 999)
    expect(p).toEqual(product())
  })
})

describe('mergeDescriptions', () => {
  it('deduplikuje po id (pierwszy wygrywa) z zachowaniem kolejności', () => {
    const out = mergeDescriptions(
      [desc('a', false, 'A1'), desc('b'), desc('a', false, 'A2'), desc('c')],
      'b',
    )
    expect(out.map((d) => d.id)).toEqual(['a', 'b', 'c'])
    expect(out[0].text).toBe('A1')
  })

  it('aktywny jest wyłącznie opis activeId', () => {
    const out = mergeDescriptions([desc('a', true), desc('b'), desc('c', true)], 'b')
    expect(out.map((d) => d.active)).toEqual([false, true, false])
  })

  it('bez activeId aktywny jest pierwszy scalony', () => {
    const out = mergeDescriptions([desc('a'), desc('b', true)], undefined)
    expect(out.map((d) => d.active)).toEqual([true, false])
  })

  it('zwraca kopie — nie mutuje wejścia', () => {
    const input = [desc('a', true), desc('b')]
    const out = mergeDescriptions(input, 'b')
    expect(out[0]).not.toBe(input[0])
    expect(input.map((d) => d.active)).toEqual([true, false])
  })

  it('pusta lista daje pustą listę', () => {
    expect(mergeDescriptions([], 'x')).toEqual([])
  })
})

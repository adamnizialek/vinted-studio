import { describe, it, expect } from 'vitest'
import { inView, isShared, ownerNames, ownerToSave, people, personKey, personOf } from './accounts'

const acc = (id: string, owner?: string, bannedAt?: number) => ({ id, name: `konto-${id}`, owner, bannedAt })

describe('people', () => {
  it('groups accounts with the same owner, ignoring case and surrounding spaces', () => {
    const list = [acc('a', 'Adam'), acc('b'), acc('c', ' adam '), acc('d', 'Zosia')]
    const res = people(list)
    expect(res.map((p) => [p.name, p.named, p.accounts.map((a) => a.id)])).toEqual([
      ['Adam', true, ['a', 'c']],
      ['konto-b', false, ['b']],
      ['Zosia', true, ['d']],
    ])
  })

  it('keeps an account without an owner as its own person, as before', () => {
    expect(personKey(acc('b'))).toBe('account:b')
    expect(personKey(acc('b', '   '))).toBe('account:b')
    expect(personKey(acc('a', 'Adam'))).toBe(personKey(acc('x', 'ADAM')))
  })

  it('keeps banned accounts in their person — what they sold still counts', () => {
    const list = [acc('a', 'Adam', 1), acc('b', 'Adam')]
    expect(personOf(list, 'b')?.accounts.map((a) => a.id)).toEqual(['a', 'b'])
  })

  it('suggests each owner once, in the first spelling', () => {
    expect(ownerNames([acc('a', 'Adam'), acc('b', 'adam'), acc('c'), acc('d', 'Zosia')])).toEqual(['Adam', 'Zosia'])
  })

  it('saves an owner in the spelling other accounts already use', () => {
    const list = [acc('a', 'Adam'), acc('b')]
    expect(ownerToSave(list, 'b', '  adam ')).toBe('Adam')
    expect(ownerToSave(list, 'b', ' Ola ')).toBe('Ola')
    expect(ownerToSave(list, 'b', '   ')).toBeUndefined()
    // Sole account of a person may change its own spelling.
    expect(ownerToSave(list, 'a', 'ADAM')).toBe('ADAM')
  })
})

describe('isShared', () => {
  it('is true only for a named owner with more than one account', () => {
    const [adam, solo, zosia] = people([acc('a', 'Adam'), acc('b'), acc('c', 'adam'), acc('d', 'Zosia')])
    expect(isShared(adam)).toBe(true)
    expect(isShared(solo)).toBe(false) // account without an owner
    expect(isShared(zosia)).toBe(false) // named, but a single account
  })

  it('counts banned accounts towards sharing', () => {
    const [adam] = people([acc('a', 'Adam', 1), acc('b', 'Adam')])
    expect(isShared(adam)).toBe(true)
  })
})

describe('inView', () => {
  it('lets everything through in the shared view (null), including entries without an account', () => {
    expect(inView(null, 'a')).toBe(true)
    expect(inView(null)).toBe(true)
    expect(inView(null, undefined)).toBe(true)
  })

  it('keeps only entries on the view accounts', () => {
    const ids = new Set(['a', 'b'])
    expect(inView(ids, 'a')).toBe(true)
    expect(inView(ids, 'b')).toBe(true)
    expect(inView(ids, 'c')).toBe(false)
  })

  it('drops entries without an account from an account or person view', () => {
    expect(inView(new Set(['a']))).toBe(false)
    expect(inView(new Set(['a']), undefined)).toBe(false)
    expect(inView(new Set<string>(), 'a')).toBe(false)
  })
})

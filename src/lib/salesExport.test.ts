import { describe, it, expect } from 'vitest'
import type { Account, Sale } from '@/db/types'
import { people } from '@/lib/accounts'
import { dateShort } from '@/lib/format'
import {
  defaultEntryAccount,
  personSalesRecord,
  recordCsvRows,
  safeFileName,
  salesCsvRows,
  unassignedSalesCount,
} from './salesExport'

/** Lokalne południe danego dnia — spójnie z dateFromInput w aplikacji. */
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime()

const sale = (over: Partial<Sale> = {}): Sale => ({
  id: over.id ?? Math.random().toString(36).slice(2),
  productName: 'Spodnie',
  salePrice: 100,
  currency: 'PLN',
  quantity: 1,
  status: 'completed',
  soldAt: at(2026, 10, 10),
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

describe('safeFileName', () => {
  it('replaces characters forbidden in file names and trims', () => {
    expect(safeFileName(' Ala/Ola: "x" ')).toBe('Ala-Ola- -x-')
    expect(safeFileName('a<>|b')).toBe('a-b')
  })

  it('falls back to "konto" for an empty name', () => {
    expect(safeFileName('   ')).toBe('konto')
    expect(safeFileName('')).toBe('konto')
  })
})

describe('salesCsvRows', () => {
  const accName = (id?: string) => (id === 'a1' ? 'Mati' : '—')

  it('builds one row per sale with the export columns in order', () => {
    const s = sale({
      accountId: 'a1',
      brand: 'Zara',
      salePrice: 50,
      quantity: 2,
      purchaseCost: 10,
      shippingCost: 3,
      platformFee: 2,
      otherCosts: 1,
      shippingCharged: 5,
      buyer: 'kasia',
      notes: 'szybko',
    })
    const [row] = salesCsvRows([s], accName)
    expect(Object.keys(row)).toEqual([
      'Data',
      'Produkt',
      'Marka',
      'Konto',
      'Cena jedn.',
      'Ilość',
      'Koszt zakupu jedn.',
      'Wysyłka',
      'Prowizja',
      'Inne',
      'Przychód',
      'Zysk',
      'Status',
      'Kupujący',
      'Notatki',
    ])
    expect(row).toEqual({
      Data: dateShort(s.soldAt),
      Produkt: 'Spodnie',
      Marka: 'Zara',
      Konto: 'Mati',
      'Cena jedn.': 50,
      Ilość: 2,
      'Koszt zakupu jedn.': 10,
      Wysyłka: 3,
      Prowizja: 2,
      Inne: 1,
      Przychód: 105,
      Zysk: 79,
      Status: 'Zakończona',
      Kupujący: 'kasia',
      Notatki: 'szybko',
    })
  })

  it('fills missing optional fields with empty strings / zeros and unknown account with —', () => {
    const [row] = salesCsvRows([sale()], accName)
    expect(row).toMatchObject({
      Marka: '',
      Konto: '—',
      'Koszt zakupu jedn.': 0,
      Wysyłka: 0,
      Prowizja: 0,
      Inne: 0,
      Kupujący: '',
      Notatki: '',
    })
  })

  it('returns no rows for no sales', () => {
    expect(salesCsvRows([], accName)).toEqual([])
  })
})

describe('personSalesRecord', () => {
  it("uses only the person's accounts and keeps the running total from the whole year", () => {
    const rows = personSalesRecord(
      [
        sale({ accountId: 'a1', salePrice: 100, soldAt: at(2026, 1, 5) }),
        sale({ accountId: 'a2', salePrice: 40, soldAt: at(2026, 10, 2) }),
        sale({ accountId: 'other', salePrice: 999, soldAt: at(2026, 10, 2) }),
        sale({ salePrice: 999, soldAt: at(2026, 10, 2) }),
      ],
      [{ id: 'a1' }, { id: 'a2' }],
      { from: at(2026, 10, 1, 0) },
    )
    expect(rows).toEqual([{ date: '2026-10-02', amount: 40, cumulativeYear: 140 }])
  })

  it('is empty when the person has no sales in the range', () => {
    expect(personSalesRecord([sale({ accountId: 'a1' })], [{ id: 'a1' }], { from: at(2027, 1, 1) })).toEqual([])
  })
})

describe('recordCsvRows', () => {
  it('numbers rows from 1 and formats amounts with a decimal comma', () => {
    expect(
      recordCsvRows([
        { date: '2026-10-01', amount: 100, cumulativeYear: 100 },
        { date: '2026-10-02', amount: 50.5, cumulativeYear: 150.5 },
      ]),
    ).toEqual([
      {
        'Lp.': 1,
        'Data sprzedaży': '2026-10-01',
        'Kwota sprzedaży (zł)': '100,00',
        'Narastająco od początku roku (zł)': '100,00',
      },
      {
        'Lp.': 2,
        'Data sprzedaży': '2026-10-02',
        'Kwota sprzedaży (zł)': '50,50',
        'Narastająco od początku roku (zł)': '150,50',
      },
    ])
  })

  it('returns no rows for an empty record', () => {
    expect(recordCsvRows([])).toEqual([])
  })
})

describe('unassignedSalesCount', () => {
  it('counts sales without an account inside the range only', () => {
    const sales = [
      sale({ soldAt: at(2026, 10, 2) }),
      sale({ soldAt: at(2026, 10, 3) }),
      sale({ soldAt: at(2026, 9, 1) }),
      sale({ accountId: 'a1', soldAt: at(2026, 10, 2) }),
    ]
    expect(unassignedSalesCount(sales, { from: at(2026, 10, 1, 0) })).toBe(2)
    expect(unassignedSalesCount(sales, {})).toBe(3)
    expect(unassignedSalesCount([], {})).toBe(0)
  })
})

describe('defaultEntryAccount', () => {
  const ala1 = acc('ala1', { owner: 'Ala' })
  const ala2 = acc('ala2', { owner: 'Ala' })
  const banned = acc('alaBan', { owner: 'Ala', bannedAt: 5 })
  const solo = acc('solo')
  const accounts = [banned, ala1, ala2, solo]
  const ala = people(accounts).find((p) => p.name === 'Ala')!
  const alaIds = new Set(ala.accounts.map((a) => a.id))

  it('uses the viewed account', () => {
    expect(
      defaultEntryAccount({
        viewAccount: solo,
        viewPerson: undefined,
        viewIds: new Set(['solo']),
        accounts,
        defaultAccountId: 'ala1',
      }),
    ).toBe('solo')
  })

  it('uses the settings default in the shared view (no person)', () => {
    expect(
      defaultEntryAccount({ viewAccount: undefined, viewPerson: undefined, viewIds: null, accounts, defaultAccountId: 'solo' }),
    ).toBe('solo')
  })

  it('drops a banned or missing default in the shared view', () => {
    expect(
      defaultEntryAccount({ viewAccount: undefined, viewPerson: undefined, viewIds: null, accounts, defaultAccountId: 'alaBan' }),
    ).toBeUndefined()
    expect(
      defaultEntryAccount({ viewAccount: undefined, viewPerson: undefined, viewIds: null, accounts, defaultAccountId: undefined }),
    ).toBeUndefined()
  })

  it("keeps the default when it is one of the person's accounts", () => {
    expect(
      defaultEntryAccount({ viewAccount: undefined, viewPerson: ala, viewIds: alaIds, accounts, defaultAccountId: 'ala2' }),
    ).toBe('ala2')
  })

  it("falls back to the person's first active account when the default is outside the view", () => {
    expect(
      defaultEntryAccount({ viewAccount: undefined, viewPerson: ala, viewIds: alaIds, accounts, defaultAccountId: 'solo' }),
    ).toBe('ala1')
  })

  it("skips the person's banned accounts (also a banned default)", () => {
    expect(
      defaultEntryAccount({ viewAccount: undefined, viewPerson: ala, viewIds: alaIds, accounts, defaultAccountId: 'alaBan' }),
    ).toBe('ala1')
  })

  it('returns undefined when all of the person accounts are banned', () => {
    const b1 = acc('b1', { owner: 'Ola', bannedAt: 1 })
    const b2 = acc('b2', { owner: 'Ola', bannedAt: 2 })
    const ola = people([b1, b2])[0]
    expect(
      defaultEntryAccount({
        viewAccount: undefined,
        viewPerson: ola,
        viewIds: new Set(['b1', 'b2']),
        accounts: [b1, b2],
        defaultAccountId: undefined,
      }),
    ).toBeUndefined()
  })
})

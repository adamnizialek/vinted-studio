// Czysta logika importu sprzedaży z CSV (Arkusze Google) — bez React i bez Dexie.
import { parseCsv } from '@/lib/csv'
import {
  hasRequired,
  looksLikeHeaderRow,
  resolveColumns,
  type ColumnMap,
  type ImportField,
  type ResolvedColumns,
} from '@/lib/columnMap'
import type { ExpenseKind } from '@/db/types'

/** Parsuje liczbę w formacie PL (przecinek dziesiętny). Zwraca undefined, gdy brak liczby. */
export function parsePlNumber(raw: string | undefined): number | undefined {
  if (raw == null) return undefined
  const cleaned = raw.replace(/\s/g, '').replace(/zł/gi, '').replace(',', '.')
  const m = cleaned.match(/-?\d+(\.\d+)?/)
  if (!m) return undefined
  const n = Number(m[0])
  return Number.isFinite(n) ? n : undefined
}

/** Parsuje datę "DD.MM.YYYY" jako południe lokalne. Zwraca null dla błędnych/poza zakresem. */
export function parsePlDate(raw: string | undefined): number | null {
  if (!raw) return null
  const m = raw.trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/)
  if (!m) return null
  const day = Number(m[1])
  const mon = Number(m[2])
  const year = Number(m[3])
  if (mon < 1 || mon > 12 || day < 1 || day > 31) return null
  if (year < 2020 || year > 2030) return null
  const d = new Date(year, mon - 1, day, 12, 0, 0, 0)
  if (d.getFullYear() !== year || d.getMonth() !== mon - 1 || d.getDate() !== day) return null
  return d.getTime()
}

export type ImportBucket = 'ready' | 'review' | 'excluded'

export interface ParsedRow {
  /** 1-based indeks wiersza danych w pliku (nagłówek = 0). */
  rowIndex: number
  bucket: ImportBucket
  /** Powody (PL) — dla kubełków review/excluded. */
  issues: string[]
  productName: string
  dateTs: number | null
  salePrice?: number
  purchaseCost?: number
  status: 'completed' | 'returned'
  excludedReason?: 'fee'
}

export interface ParsedSheet {
  rows: ParsedRow[]
  /** false → nagłówków nie rozpoznano; kolumny trzeba wskazać ręcznie. */
  headerDetected: boolean
  /** Faktycznie użyte przypisanie kolumn — do pokazania i poprawienia w UI. */
  columns: ColumnMap
  /** Czy pierwszy wiersz potraktowano jako nagłówek (a nie jako dane). */
  hasHeaderRow: boolean
}

/** Czysty szkic sprzedaży gotowy do zapisu (bez pól nadawanych przez DB). */
export interface DraftSale {
  soldAt: number
  productName: string
  salePrice: number
  purchaseCost?: number
  status: 'completed' | 'returned'
}

/** Pola, które import sprzedaży potrafi wykorzystać. */
export const SALES_FIELDS: readonly ImportField[] = ['date', 'name', 'purchase', 'sale']

/** Minimum, bez którego import sprzedaży nie ma sensu. Data i cena zakupu są opcjonalne. */
const SALES_REQUIRED: readonly ImportField[] = ['name', 'sale']

/** Czy przypisanie kolumn wystarcza, by cokolwiek zaimportować. */
export function salesColumnsUsable(map: ColumnMap): boolean {
  return hasRequired(map, SALES_REQUIRED)
}

/** Pozycyjny plan awaryjny dla arkusza `finessin` (A=Data, B=Nazwa, C=Zakup, D=Sprzedaż). */
const SALES_POSITIONAL: ColumnMap = { date: 0, name: 1, purchase: 2, sale: 3 }

export const FEE_RE = /podbic|ekspozycj/i
const RETURN_RE = /\(zwrot\)/i

function classifyRow(cells: string[], col: ColumnMap, rowIndex: number): ParsedRow | null {
  // Pole nieobecne w pliku (brak indeksu) czytamy jako pustą komórkę — wiersz trafi
  // wtedy do „do sprawdzenia" i użytkownik uzupełni brak ręcznie.
  const cell = (i: number | undefined) => (i === undefined ? '' : (cells[i] ?? '').trim())
  const name = cell(col.name)
  const rawDate = cell(col.date)
  const rawSale = cell(col.sale)
  const rawPurchase = cell(col.purchase)

  if (!name && !rawDate && !rawSale && !rawPurchase) return null // pusty wiersz separujący

  const salePrice = parsePlNumber(rawSale)
  const purchaseCost = parsePlNumber(rawPurchase)
  const dateTs = parsePlDate(rawDate)
  const isReturn = RETURN_RE.test(name) || RETURN_RE.test(rawSale) || RETURN_RE.test(rawPurchase)
  const status: 'completed' | 'returned' = isReturn ? 'returned' : 'completed'

  const issues: string[] = []
  const isFee = FEE_RE.test(name) && (salePrice === undefined || salePrice <= 0)

  let bucket: ImportBucket
  let excludedReason: ParsedRow['excludedReason']
  if (isFee) {
    bucket = 'excluded'
    excludedReason = 'fee'
    issues.push('Opłata (podbicie/ekspozycja) — nie sprzedaż')
  } else if (!name) {
    bucket = 'review'
    issues.push('Brak nazwy')
  } else if (salePrice === undefined || salePrice <= 0) {
    bucket = 'review'
    issues.push('Brak ceny sprzedaży')
  } else if (dateTs === null) {
    bucket = 'review'
    issues.push('Brak lub niepoprawna data')
  } else {
    bucket = 'ready'
  }

  return { rowIndex, bucket, issues, productName: name, dateTs, salePrice, purchaseCost, status, excludedReason }
}

/** Ustala przypisanie kolumn dla arkusza sprzedaży (polityka w `resolveColumns`). */
export function resolveSalesColumns(header: string[], override?: ColumnMap): ResolvedColumns {
  return resolveColumns(header, SALES_FIELDS, SALES_REQUIRED, SALES_POSITIONAL, override)
}

/**
 * Klasyfikuje gotową tabelę (string[][]) sprzedaży: ustala kolumny, klasyfikuje wiersze.
 * `override` pozwala UI narzucić własne przypisanie kolumn (wartość -1 = „brak w pliku").
 */
export function parseSalesTable(table: string[][], override?: ColumnMap): ParsedSheet {
  if (table.length === 0)
    return { rows: [], headerDetected: false, columns: {}, hasHeaderRow: false }
  const { columns, headerDetected } = resolveSalesColumns(table[0], override)
  // Arkusz BEZ wiersza nagłówka (sam eksport danych) nie może stracić pierwszego wiersza.
  const hasHeaderRow = looksLikeHeaderRow(table[0])
  const rows: ParsedRow[] = []
  for (let i = hasHeaderRow ? 1 : 0; i < table.length; i++) {
    const r = classifyRow(table[i], columns, i)
    if (r) rows.push(r)
  }
  return { rows, headerDetected, columns, hasHeaderRow }
}

/** Parsuje cały plik CSV sprzedaży. */
export function parseSalesCsv(text: string, override?: ColumnMap): ParsedSheet {
  return parseSalesTable(parseCsv(text), override)
}

export interface KeyedDraft {
  key: string
  draft: DraftSale
}

/** Deterministyczny klucz treści wiersza — do wykrywania duplikatów przy ponownym imporcie. */
export function saleImportKey(
  accountId: string,
  dateTs: number | null,
  name: string,
  salePrice: number,
  purchaseCost?: number,
): string {
  const day = dateTs === null ? 'nodate' : new Date(dateTs).toISOString().slice(0, 10)
  const n = name.trim().toLowerCase().replace(/\s+/g, ' ')
  return [accountId, day, n, salePrice, purchaseCost ?? ''].join('|')
}

/**
 * Różnica multizbiorów: dla każdego klucza wstawia tylko nadmiar ponad już istniejące.
 * Zachowuje prawdziwe powtórki, a ponowny import tych samych wierszy jest idempotentny.
 */
export function dedupKeyed<T extends { key: string } = KeyedDraft>(
  existingCounts: Map<string, number>,
  keyed: T[],
): { toInsert: T[]; skipped: number } {
  const seen = new Map(existingCounts)
  const toInsert: T[] = []
  let skipped = 0
  for (const item of keyed) {
    const c = seen.get(item.key) ?? 0
    if (c > 0) {
      seen.set(item.key, c - 1)
      skipped++
    } else {
      toInsert.push(item)
    }
  }
  return { toInsert, skipped }
}

// ---------------------------------------------------------------------------
// Koszty promocji (podbicia / ekspozycja) — wyłuskiwane z tych samych arkuszy.
// ---------------------------------------------------------------------------

/** Szkic kosztu promocji gotowy do zapisu. `incurredAt` null → wymaga uzupełnienia daty. */
export interface DraftExpense {
  incurredAt: number | null
  description: string
  amount: number
  kind: ExpenseKind
}

/** Mapuje nazwę opłaty na rodzaj kosztu (spójnie z FEE_RE). */
export function expenseKindOf(name: string): ExpenseKind {
  if (/podbic/i.test(name)) return 'boost'
  if (/ekspozycj/i.test(name)) return 'exposure'
  return 'other'
}

/**
 * Z już sklasyfikowanych wierszy wyłuskuje opłaty (bucket 'excluded', reason 'fee')
 * jako szkice kosztów. Kwota = `purchaseCost` (opłata siedzi w kolumnie „Cena zakupu").
 * Wiersze bez kwoty są pomijane (nie tworzymy kosztu „0").
 */
export function parseExpenseDrafts(rows: ParsedRow[]): DraftExpense[] {
  const out: DraftExpense[] = []
  for (const r of rows) {
    if (r.bucket !== 'excluded' || r.excludedReason !== 'fee') continue
    if (r.purchaseCost == null || r.purchaseCost <= 0) continue
    out.push({
      incurredAt: r.dateTs,
      description: r.productName,
      amount: r.purchaseCost,
      kind: expenseKindOf(r.productName),
    })
  }
  return out
}

/** Deterministyczny klucz treści kosztu — do idempotentnego re-importu. */
export function expenseImportKey(
  accountId: string,
  incurredAt: number | null,
  kind: ExpenseKind,
  description: string,
  amount: number,
): string {
  const day = incurredAt === null ? 'nodate' : new Date(incurredAt).toISOString().slice(0, 10)
  const d = description.trim().toLowerCase().replace(/\s+/g, ' ')
  return [accountId, day, kind, d, amount].join('|')
}

// ---------------------------------------------------------------------------
// Dopasowanie pliku/arkusza do konta + wykrycie pliku „wszystkie przedmioty".
// ---------------------------------------------------------------------------

/** Składa tekst do porównań: małe litery, bez polskich znaków diakrytycznych. */
function fold(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
}

const NAME_STOPWORDS = new Set(['xlsx', 'xls', 'csv', 'sheet', 'arkusz'])

/**
 * Najlepsze (jednoznaczne) dopasowanie nazwy pliku/arkusza do konta — po name/notes/vintedUsername.
 * Słowa krótsze niż 3 znaki oraz rozszerzenia plików są ignorowane. Dopasowanie jest dwukierunkowym
 * podciągiem (np. słowo „zoos" pasuje do konta „zoos07"). Zwraca id konta tylko gdy pasuje DOKŁADNIE jedno.
 */
export function suggestAccountForSheet(
  sheetName: string,
  accounts: { id: string; name: string; notes?: string; vintedUsername?: string }[],
): string | undefined {
  const base = sheetName.replace(/\.(xlsx|xls|csv)$/i, '')
  const words = fold(base)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !NAME_STOPWORDS.has(w))
  if (!words.length) return undefined
  const matches = accounts.filter((a) => {
    const fields = [a.name, a.notes ?? '', a.vintedUsername ?? ''].map(fold).filter(Boolean)
    return words.some((w) => fields.some((f) => f.includes(w) || (f.length >= 3 && w.includes(f))))
  })
  return matches.length === 1 ? matches[0].id : undefined
}

/** Czy nagłówek wygląda na plik „wszystkie przedmioty" (finessin) — sygnaturą jest kolumna „Miesiąc". */
export function looksLikeStockSheet(header: string[]): boolean {
  return header.some((h) => fold(h).includes('miesiac'))
}

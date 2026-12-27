import Dexie, { type Table } from 'dexie'
import type {
  Account,
  AiModel,
  AppSettings,
  Design,
  Expense,
  ImageRecord,
  Product,
  Sale,
} from './types'
import {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_IMAGE_RESOLUTION,
  DEFAULT_TEXT_MODEL,
} from '@/lib/constants'
import { type SyncTable } from '@/sync/core'

/** Wpis kolejki wychodzącej — wiersz zmieniony lokalnie i czekający na push. */
export interface OutboxEntry {
  table: SyncTable
  id: string
  /** 0 = upsert, 1 = tombstone (usunięcie). */
  deleted: 0 | 1
  /** Czas zmiany (ms) — używany przy budowaniu pushu, zwłaszcza dla tombstone'ów. */
  updatedAt: number
  /**
   * Tombstone usunięcia, które można jeszcze cofnąć: synchronizacja go nie wypycha
   * przed tym czasem (ms), więc chmura (w tym zdjęcia w R2) zostaje nietknięta do
   * końca okna „Cofnij”. Brak = wypychaj od razu.
   */
  holdUntil?: number
}

/** Pojedyncza wartość metadanych synchronizacji (np. kursor, id urządzenia). */
export interface SyncMeta {
  key: string
  value: unknown
}

/** Lokalny (niesynchronizowany) znacznik: blob obrazu czeka na upload do R2. */
export interface BlobUpload {
  id: string
}

export class VintedStudioDB extends Dexie {
  products!: Table<Product, string>
  designs!: Table<Design, string>
  models!: Table<AiModel, string>
  accounts!: Table<Account, string>
  sales!: Table<Sale, string>
  expenses!: Table<Expense, string>
  images!: Table<ImageRecord, string>
  settings!: Table<AppSettings, string>
  outbox!: Table<OutboxEntry, [SyncTable, string]>
  sync_meta!: Table<SyncMeta, string>
  blob_outbox!: Table<BlobUpload, string>

  constructor() {
    super('vinted-studio')
    this.version(1).stores({
      products:
        'id, status, accountId, brand, category, createdAt, updatedAt, soldAt, *tags',
      models: 'id, createdAt, updatedAt',
      accounts: 'id, createdAt',
      sales: 'id, accountId, productId, soldAt, status, createdAt',
      images: 'id, kind, productId, modelId, createdAt',
      settings: 'id',
    })
    // v2: dodaje kolejkę synchronizacji (outbox) + metadane (kursor), oraz
    // uzupełnia `updatedAt` na encjach, które wcześniej go nie miały.
    this.version(2)
      .stores({
        outbox: '[table+id], table',
        sync_meta: 'key',
        blob_outbox: 'id',
      })
      .upgrade(async (tx) => {
        const backfill = (r: { createdAt?: number; updatedAt?: number }) => {
          if (r.updatedAt == null) r.updatedAt = r.createdAt ?? Date.now()
        }
        await tx.table('accounts').toCollection().modify(backfill)
        await tx.table('sales').toCollection().modify(backfill)
        await tx.table('images').toCollection().modify(backfill)
        await tx
          .table('settings')
          .toCollection()
          .modify((s: { updatedAt?: number }) => {
            if (s.updatedAt == null) s.updatedAt = Date.now()
          })
      })
    // v3: dodaje tabelę kosztów promocji (podbicia/ekspozycja). Czysto addytywne —
    // nowa pusta tabela, brak migracji danych.
    this.version(3).stores({
      expenses: 'id, accountId, incurredAt, createdAt',
    })
    // v4: model współdzielony (Design) + indeks designId na products. Czysto
    // addytywne — nowa pusta tabela i nowy indeks, brak migracji danych.
    this.version(4).stores({
      designs: 'id, createdAt, updatedAt',
      products:
        'id, status, accountId, brand, category, createdAt, updatedAt, soldAt, designId, *tags',
    })
    // v5: cykl życia oferty. listedAt/listedAtApprox/coverImageId to pola
    // NIEINDEKSOWANE (jadą za darmo w blobie sync — brak zmiany stores, brak
    // migracji D1). Backfill: istniejące przedmioty 'listed' bez listedAt
    // dostają przybliżoną datę z updatedAt i flagę listedAtApprox (UI sygnalizuje
    // przybliżenie). Nie rusza updatedAt ani outboxu — wartość jest deterministyczna
    // (z synchronizowanego updatedAt), więc każde urządzenie policzy ją tak samo.
    this.version(5).upgrade(async (tx) => {
      await tx
        .table('products')
        .toCollection()
        .modify(
          (p: {
            status?: string
            listedAt?: number
            listedAtApprox?: boolean
            updatedAt?: number
            createdAt?: number
          }) => {
            if (p.status === 'listed' && p.listedAt == null) {
              p.listedAt = p.updatedAt ?? p.createdAt ?? Date.now()
              p.listedAtApprox = true
            }
          },
        )
    })
  }
}

export const db = new VintedStudioDB()

export const SCHEMA_VERSION = 5

export const DEFAULT_SETTINGS: AppSettings = {
  id: 'app',
  geminiApiKey: '',
  textModel: DEFAULT_TEXT_MODEL,
  imageModel: DEFAULT_IMAGE_MODEL,
  imageResolution: DEFAULT_IMAGE_RESOLUTION,
  currency: 'PLN',
  appendSignature: false,
  signature: 'Wysyłka w 24h 📦 Pytaj śmiało, łączę przesyłki! 💌',
  imagesGenerated: 0,
  imageVariants: 1,
  schemaVersion: SCHEMA_VERSION,
  updatedAt: 0,
}

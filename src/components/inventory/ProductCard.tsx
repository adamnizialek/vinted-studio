import clsx from 'clsx'
import type { Account, Product } from '@/db/types'
import { coverImageIdOf } from '@/lib/listing'
import { money } from '@/lib/format'
import { Thumb } from '@/components/ImageView'
import { ProductListingPicker } from '@/components/ListingPicker'

/** Karta pojedynczego produktu w Magazynie. */
export function ProductCard({ product: p, accounts, selecting, selected, onToggle, onOpen }: {
  product: Product
  accounts: Account[]
  selecting: boolean
  selected: boolean
  onToggle: () => void
  onOpen: () => void
}) {
  const cover = coverImageIdOf(p)
  return (
    <div className="card group relative overflow-hidden transition hover:shadow-pop">
      {/* Stretched navigate hit-area — a real <button> (keyboard + focus-ring
          intact). Sits BEHIND content; content is pointer-events-none so clicks
          fall through, except the pickers which re-enable pointer-events. */}
      <button
        type="button"
        aria-label={`Otwórz ${p.name || 'produkt'}`}
        onClick={() => (selecting ? onToggle() : onOpen())}
        className="absolute inset-0 z-0 rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-400"
      />
      {selecting && (
        <label className="pointer-events-auto absolute right-2 top-2 z-20 flex h-7 w-7 items-center justify-center rounded-lg bg-surface/90 ring-1 ring-ink-200">
          <input
            type="checkbox"
            checked={selected}
            onChange={() => onToggle()}
            aria-label="Zaznacz do połączenia"
          />
        </label>
      )}
      <div className="pointer-events-none relative z-10">
        <div className="relative aspect-square w-full bg-ink-100">
          {/* Zamówione — jeszcze nie w magazynie: zdjęcie i opis przygaszone. */}
          <Thumb
            imageId={cover}
            className={clsx('h-full w-full object-cover', p.status === 'incoming' && 'opacity-50')}
            alt={p.name}
          />
          <ProductListingPicker
            product={p}
            accounts={accounts}
            className="pointer-events-auto absolute left-2 top-2 max-w-[calc(100%-1rem)]"
          />
          {p.generatedPhotoIds.length > 0 && (
            <span className="badge absolute right-2 top-2 bg-brand-500 text-white shadow-sm">
              AI {p.generatedPhotoIds.length}
            </span>
          )}
        </div>
        <div className={clsx('p-3', p.status === 'incoming' && 'opacity-50')}>
          <p className="truncate font-semibold text-ink-900">{p.name || 'Bez nazwy'}</p>
          <div className="mt-0.5 flex items-center justify-between">
            <p className="truncate text-xs text-ink-400">
              {[p.sizeLabel, p.brand].filter(Boolean).join(' · ') || '—'}
            </p>
            <p className="shrink-0 text-sm font-bold text-brand-600">
              {p.listingPrice ? money(p.listingPrice, p.currency) : '—'}
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}

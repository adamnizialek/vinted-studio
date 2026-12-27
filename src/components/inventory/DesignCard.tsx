import { Fragment } from 'react'
import clsx from 'clsx'
import type { Account, Design, Product } from '@/db/types'
import { sizeStockParts } from '@/lib/designs'
import { allIncoming as isAllIncoming, designListedOn, priceRangeText } from '@/lib/inventoryView'
import { Thumb } from '@/components/ImageView'
import { AccountDot } from '@/components/ListingPicker'

/** Karta modelu w Magazynie: cena z przefiltrowanych sztuk, stan i konta z całego modelu. */
export function DesignCard({ design, members, allMembers, cover, onOpen, selecting, selected, onToggle, accounts }: {
  design: Design; members: Product[]; allMembers: Product[]; cover?: string; onOpen: () => void
  selecting?: boolean; selected?: boolean; onToggle?: () => void; accounts: Account[]
}) {
  const priceText = priceRangeText(members)
  // Konta, na których wisi którykolwiek rozmiar modelu (liczba rozmiarów jest w linii pod nazwą).
  const listedOn = designListedOn(design, allMembers, accounts)
  // Cały model jeszcze w drodze — przygaszony jak pojedyncza zamówiona sztuka.
  const allIncoming = isAllIncoming(allMembers)
  return (
    <div className="card group relative overflow-hidden transition hover:shadow-pop">
      <button
        type="button"
        aria-label={selecting ? `Wybierz model ${design.name || 'model'} jako docelowy` : `Otworz model ${design.name || 'model'}`}
        onClick={() => (selecting ? onToggle?.() : onOpen())}
        className="absolute inset-0 z-0 rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-400"
      />
      {selecting && (
        <label className="pointer-events-auto absolute right-2 top-2 z-20 flex h-7 w-7 items-center justify-center rounded-lg bg-surface/90 ring-1 ring-ink-200">
          <input
            type="checkbox"
            checked={!!selected}
            onChange={() => onToggle?.()}
            aria-label="Wybierz jako model docelowy"
          />
        </label>
      )}
      <div className="pointer-events-none relative z-10">
        <div className="relative aspect-square w-full bg-ink-100">
          <Thumb
            imageId={cover}
            className={clsx('h-full w-full object-cover', allIncoming && 'opacity-50')}
            alt={design.name}
          />
          {allMembers.length === 0 && (
            <span className="badge absolute left-2 top-2 bg-amber-100 text-amber-800 shadow-sm">
              Brak rozmiarów
            </span>
          )}
          {listedOn.length > 0 && (
            <div
              className="absolute left-2 top-2 flex max-w-[calc(100%-4rem)] flex-wrap gap-1"
              aria-label={`Wystawiony na: ${listedOn.map((a) => a.name).join(', ')}`}
            >
              {listedOn.map((a) => (
                <span key={a.id} className="badge max-w-full bg-black/70 text-white shadow-sm backdrop-blur-sm">
                  <AccountDot account={a} />
                  <span className="truncate">{a.name}</span>
                </span>
              ))}
            </div>
          )}
          {!selecting && design.generatedPhotoIds.length > 0 && (
            <span className="badge absolute right-2 top-2 bg-brand-500 text-white shadow-sm">
              AI {design.generatedPhotoIds.length}
            </span>
          )}
        </div>
        <div className="p-3">
          <div className={clsx(allIncoming && 'opacity-50')}>
            <p className="truncate font-semibold text-ink-900">{design.name || 'Bez nazwy'}</p>
            <div className="mt-0.5 flex items-center justify-between">
              <p className="truncate text-xs text-ink-400">{design.brand}</p>
              {allMembers.length > 0 && (
                <p className="shrink-0 text-sm font-bold text-brand-600">{priceText}</p>
              )}
            </div>
          </div>
          <p className="mt-2 truncate text-xs text-ink-400">
            {/* Cały model (nie tylko przefiltrowane sztuki): ile zostało i ile sprzedano. */}
            {allMembers.length === 0 && 'Zdjęcia i opisy czekają na rozmiar'}
            {sizeStockParts(allMembers).map((part, i) => (
              <Fragment key={i}>
                {i > 0 && ' · '}
                <span className={part.incoming ? 'opacity-50' : undefined}>{part.label}</span>
              </Fragment>
            ))}
          </p>
        </div>
      </div>
    </div>
  )
}

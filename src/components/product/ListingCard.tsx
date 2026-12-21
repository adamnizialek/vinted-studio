import { Check, ExternalLink } from 'lucide-react'
import type { Product } from '@/db/types'
import { dateFromInput, dateInputValue, relative } from '@/lib/format'
import { listingHref } from '@/lib/listing'
import { Button, Field, TextInput } from '@/components/ui'
import { changeStatus, type UpdateFn } from './shared'

// ── Ogłoszenie (capture „Wystawiono” + link) ─────────────────────────────────
export function ListingCard({
  draft,
  update,
  editableDate,
}: {
  draft: Product
  update: UpdateFn
  /** Samodzielny produkt: datę wystawienia poprawia się tutaj. W modelu idzie za jego
   *  ogłoszeniami (chip u góry), więc tu tylko ją pokazujemy. */
  editableDate: boolean
}) {
  const href = listingHref(draft.listingUrl)
  const today = dateInputValue(Date.now())
  const canMarkListed =
    draft.status !== 'listed' && draft.status !== 'sold' && draft.status !== 'archived'

  return (
    <div className="card space-y-3 p-5">
      <div className="flex items-center justify-between gap-2">
        <p className="label !mb-0">Ogłoszenie na Vinted</p>
        {draft.status === 'listed' && draft.listedAt != null && (
          <span
            className="text-xs text-ink-400"
            title={draft.listedAtApprox ? 'Data przybliżona (z historii edycji)' : undefined}
          >
            Wystawiono {draft.listedAtApprox ? '≈ ' : ''}
            {relative(draft.listedAt)}
          </span>
        )}
      </div>

      {draft.status === 'listed' && editableDate && (
        <Field label="Wystawione od">
          <TextInput
            type="date"
            value={draft.listedAt != null ? dateInputValue(draft.listedAt) : ''}
            max={today}
            onChange={(e) => {
              if (!e.target.value) return
              const now = Date.now()
              update({
                listedAt: Math.min(dateFromInput(e.target.value, now), now),
                listedAtApprox: undefined,
              })
            }}
          />
        </Field>
      )}

      <Field label="Link do ogłoszenia">
        <div className="flex gap-2">
          <TextInput
            type="url"
            inputMode="url"
            value={draft.listingUrl ?? ''}
            onChange={(e) => update({ listingUrl: e.target.value || undefined })}
            placeholder="https://vinted.pl/items/…"
          />
          {href && (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-ghost btn-sm shrink-0"
              title="Otwórz ogłoszenie"
              aria-label="Otwórz ogłoszenie na Vinted"
            >
              <ExternalLink size={15} />
            </a>
          )}
        </div>
      </Field>

      {canMarkListed && (
        <Button
          variant="primary"
          className="w-full"
          onClick={() => changeStatus(draft, 'listed', update)}
        >
          <Check size={16} /> Oznacz jako wystawione
        </Button>
      )}
    </div>
  )
}

import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { Camera, Copy, Tag } from 'lucide-react'
import type { Measurements, Product } from '@/db/types'
import { productExtras } from '@/lib/extraFields'
import { CATEGORY_SUGGESTIONS, CURRENCY_OPTIONS, DEFAULT_CONDITION, SIZE_SUGGESTIONS } from '@/lib/constants'
import { money } from '@/lib/format'
import { accountLabel, selectableAccounts } from '@/lib/accounts'
import { suggestPrice } from '@/lib/pricing'
import { buildSeoTitle } from '@/lib/prompts'
import { copyText } from '@/lib/share'
import { Button, Field, MoreFields, NumberInput, Select, TextArea, TextInput } from '@/components/ui'
import { ListingCard } from './ListingCard'
import type { UpdateFn } from './shared'

// ── Szczegóły ───────────────────────────────────────────────────────────────
// Na wierzchu tylko to, czego właściciel faktycznie używa (rozmiar, stan, ceny, konto).
// Rzadko wypełniane pola (marka, kategoria, materiał, tagi, wymiary…) są zwinięte
// w „Więcej szczegółów” — dane i podpowiedzi AI zostają, nic nie jest usuwane.
export function DetailsTab({
  draft,
  update,
  accounts,
  inDesign = false,
}: {
  draft: Product
  update: UpdateFn
  accounts: { id: string; name: string; bannedAt?: number }[]
  /** Edytor modelu: część zwiniętych pól jest wspólna dla wszystkich rozmiarów. */
  inDesign?: boolean
}) {
  const suggestion = useMemo(
    () => suggestPrice(draft.retailPrice ?? 0, DEFAULT_CONDITION),
    [draft.retailPrice],
  )
  const seoTitle = useMemo(() => buildSeoTitle(draft), [draft])
  const extras = useMemo(() => productExtras(draft), [draft])

  const setM = (key: keyof Measurements, v: number | undefined) =>
    update({ measurements: { ...draft.measurements, [key]: v } })

  // Pola wspólne dla modelu (SHARED_FIELDS) — w edytorze modelu zmieniają wszystkie rozmiary.
  const sharedFields = (
    <>
      <Field label="Kolor">
        <TextInput value={draft.color ?? ''} onChange={(e) => update({ color: e.target.value })} placeholder="np. czarny" />
      </Field>
      <Field label="Marka">
        <TextInput value={draft.brand ?? ''} onChange={(e) => update({ brand: e.target.value })} placeholder="np. Zara" />
      </Field>
      <Field label="Kategoria">
        <TextInput
          list="cat-list"
          value={draft.category ?? ''}
          onChange={(e) => update({ category: e.target.value })}
          placeholder="np. Kobiety / Ubrania"
        />
        <datalist id="cat-list">
          {CATEGORY_SUGGESTIONS.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </Field>
      <Field label="Materiał">
        <TextInput value={draft.material ?? ''} onChange={(e) => update({ material: e.target.value })} placeholder="np. 100% bawełna" />
      </Field>
      <Field label="Tagi / słowa kluczowe" className="sm:col-span-2">
        <TextInput
          value={draft.tags.join(', ')}
          onChange={(e) =>
            update({ tags: e.target.value.split(',').map((t) => t.trim()).filter(Boolean) })
          }
          placeholder="oddziel przecinkami: oversize, vintage, lato"
        />
      </Field>
    </>
  )

  const ownFields = (
    <>
      <Field label="Notatki (w tym wady)" className="sm:col-span-2">
        <TextArea
          rows={2}
          value={draft.notes ?? ''}
          onChange={(e) => update({ notes: e.target.value })}
          placeholder="np. drobna plamka na rękawie, lekko sprane"
        />
      </Field>
      <Field label="Ilość">
        <NumberInput
          integer
          value={draft.quantity}
          onValueChange={(n) => update({ quantity: Math.max(1, n ?? 1) })}
        />
      </Field>
      <Field label="Waluta">
        <Select value={draft.currency} onChange={(e) => update({ currency: e.target.value })}>
          {CURRENCY_OPTIONS.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
      </Field>
    </>
  )

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        <div className="card grid gap-4 p-5 sm:grid-cols-2">
          <Field label="Rozmiar">
            <TextInput
              list="size-list"
              value={draft.sizeLabel ?? ''}
              onChange={(e) => update({ sizeLabel: e.target.value })}
              placeholder="np. M / 38"
            />
            <datalist id="size-list">
              {SIZE_SUGGESTIONS.map((s, i) => (
                <option key={i} value={s} />
              ))}
            </datalist>
          </Field>
          <Field label={`Cena wystawienia (${draft.currency})`}>
            <NumberInput
              value={draft.listingPrice}
              onValueChange={(n) => update({ listingPrice: n })}
              placeholder="0"
            />
          </Field>
          <Field label="Cena zakupu (koszt)">
            <NumberInput
              value={draft.purchasePrice}
              onValueChange={(n) => update({ purchasePrice: n })}
              placeholder="0"
            />
          </Field>
          <Field label="Konto">
            <Select value={draft.accountId ?? ''} onChange={(e) => update({ accountId: e.target.value || undefined })}>
              <option value="">— brak —</option>
              {selectableAccounts(accounts, draft.accountId).map((a) => (
                <option key={a.id} value={a.id}>
                  {accountLabel(a)}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="card p-5">
          <MoreFields filled={extras}>
            <div className="space-y-5">
              {inDesign ? (
                <>
                  <div>
                    <p className="mb-3 text-sm font-semibold text-ink-800">Wspólne dla wszystkich rozmiarów</p>
                    <div className="grid gap-4 sm:grid-cols-2">{sharedFields}</div>
                  </div>
                  <div>
                    <p className="mb-3 text-sm font-semibold text-ink-800">Tylko ten rozmiar</p>
                    <div className="grid gap-4 sm:grid-cols-2">{ownFields}</div>
                  </div>
                </>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  {sharedFields}
                  {ownFields}
                </div>
              )}

              {/* Wymiary */}
              <div>
                <p className="label">Wymiary (cm) — kupujący często o nie pytają</p>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {(
                    [
                      ['chest', 'Szer./klatka'],
                      ['length', 'Długość'],
                      ['sleeve', 'Rękaw'],
                      ['waist', 'Pas'],
                      ['hips', 'Biodra'],
                      ['inseam', 'Nogawka wewn.'],
                      ['shoulders', 'Ramiona'],
                      ['footLength', 'Wkładka'],
                    ] as const
                  ).map(([key, label]) => (
                    <Field key={key} label={label}>
                      <NumberInput value={draft.measurements?.[key]} onValueChange={(n) => setM(key, n)} />
                    </Field>
                  ))}
                </div>
              </div>

              {/* Kalkulator ceny */}
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <Tag size={16} className="text-brand-500" />
                  <p className="font-bold text-ink-900">Kalkulator ceny</p>
                </div>
                <Field label="Cena detaliczna (nowa)" hint="Wyliczy sugerowany przedział dla rzeczy nowej bez metki.">
                  <NumberInput
                    value={draft.retailPrice}
                    onValueChange={(n) => update({ retailPrice: n })}
                    placeholder="np. 199"
                  />
                </Field>
                {suggestion && (
                  <div className="space-y-2 rounded-xl bg-ink-50 p-3 text-sm">
                    <div className="flex justify-between">
                      <span className="text-ink-500">Sugerowany przedział</span>
                      <span className="font-semibold">
                        {money(suggestion.low, draft.currency)} – {money(suggestion.high, draft.currency)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-ink-500">Cena z miejscem na rabat</span>
                      <button className="chip hover:bg-brand-100" onClick={() => update({ listingPrice: suggestion.anchor })}>
                        {money(suggestion.anchor, draft.currency)} → użyj
                      </button>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-ink-500">Próg ofert (min.)</span>
                      <span className="font-semibold text-amber-600">{money(suggestion.floor, draft.currency)}</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </MoreFields>
        </div>
      </div>

      {/* Boczna kolumna: tytuł SEO + ogłoszenie + Studio */}
      <div className="space-y-4">

        {/* Tytuł SEO */}
        <div className="card space-y-2 p-5">
          <p className="label">Tytuł ogłoszenia (SEO)</p>
          <p className="rounded-xl bg-ink-50 px-3 py-2 text-sm text-ink-800">{seoTitle || '—'}</p>
          <Button variant="ghost" className="btn-sm w-full" onClick={() => copyText(seoTitle)} disabled={!seoTitle}>
            <Copy size={14} /> Kopiuj tytuł
          </Button>
        </div>

        {/* Ogłoszenie: capture „Wystawiono” + link */}
        <ListingCard draft={draft} update={update} editableDate={!inDesign} />

        <Link to={`/studio/${draft.id}`} className="btn-primary w-full">
          <Camera size={16} /> Zdjęcia na modelce (Studio)
        </Link>
      </div>
    </div>
  )
}

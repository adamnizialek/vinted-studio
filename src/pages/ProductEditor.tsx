import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowLeft, Check, Plus, Trash2, Unlink } from 'lucide-react'
import clsx from 'clsx'
import {
  addSizeToDesign,
  db,
  deleteDesignCascade,
  deleteProductCascade,
  dissolveDesign,
  patchEntity,
  putEntity,
} from '@/db/db'
import type { Design, Product, ProductStatus } from '@/db/types'
import { resolveProduct, SHARED_FIELDS, visibleSizes } from '@/lib/designs'
import { toastWithUndo } from '@/lib/undoDelete'
import { statusOptionsFor } from '@/lib/constants'
import { effectiveListings, listedAccountIds } from '@/lib/listing'
import { requiresSaleModal } from '@/lib/productActions'
import { DesignListingPicker, ProductListingPicker } from '@/components/ListingPicker'
import { Button, Select } from '@/components/ui'
import { SoldModal } from '@/components/SoldModal'
import { changeStatus, type UpdateFn } from '@/components/product/shared'
import { DetailsTab } from '@/components/product/DetailsTab'
import { PhotosTab } from '@/components/product/PhotosTab'
import { DescriptionsTab } from '@/components/product/DescriptionsTab'
import { EmptyDesign } from '@/components/product/EmptyDesign'

export function ProductEditor() {
  const { id, designId } = useParams()
  if (designId) return <DesignEditor designId={designId} />
  return <StandaloneEditor id={id} />
}

function StandaloneEditor({ id }: { id: string | undefined }) {
  const nav = useNavigate()
  const accounts = useLiveQuery(() => db.accounts.toArray(), [])
  const [draft, setDraft] = useState<Product | null>(null)
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<'detale' | 'zdjecia' | 'opisy'>('detale')
  const [soldOpen, setSoldOpen] = useState(false)

  useEffect(() => {
    let alive = true
    setLoading(true)
    db.products.get(id!).then((p) => {
      if (alive) {
        setDraft(p ?? null)
        setLoading(false)
      }
    })
    return () => {
      alive = false
    }
  }, [id])

  // Patch może być obiektem lub funkcją (prev => patch). Forma funkcyjna jest
  // bezpieczna przy operacjach po await (dodawanie/usuwanie zdjęć), bo liczy
  // nową wartość z NAJświeższego stanu, nie ze starego snapshotu z domknięcia.
  const update = (patch: Partial<Product> | ((prev: Product) => Partial<Product>)) => {
    setDraft((prev) => {
      if (!prev) return prev
      const p = typeof patch === 'function' ? patch(prev) : patch
      const next = { ...prev, ...p, updatedAt: Date.now() }
      void putEntity('products', next)
      return next
    })
  }

  if (loading) return <div className="py-20 text-center text-ink-400">Wczytywanie…</div>
  if (!draft)
    return (
      <div className="py-20 text-center">
        <p className="text-ink-500">Nie znaleziono produktu.</p>
        <Link to="/magazyn" className="btn-ghost mt-4 inline-flex">
          <ArrowLeft size={16} /> Wróć do magazynu
        </Link>
      </div>
    )

  const remove = async () => {
    if (!window.confirm('Usunąć ten produkt wraz ze zdjęciami?')) return
    const label = draft.name.trim() ? `produkt „${draft.name.trim()}”` : 'produkt'
    toastWithUndo(`Usunięto ${label}.`, await deleteProductCascade(draft.id), label)
    nav('/magazyn')
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <button onClick={() => nav('/magazyn')} className="btn-ghost btn-sm">
          <ArrowLeft size={15} /> Magazyn
        </button>
        <div className="flex items-center gap-2">
          {/* Status, konto i data wystawienia w jednym wyborze (jak w siatce Magazynu). */}
          <ProductListingPicker
            product={draft}
            accounts={accounts ?? []}
            onPatch={update}
            className="!px-3 !py-1.5 !text-sm"
          />
          {!requiresSaleModal(draft.status) && (
            <Button variant="soft" onClick={() => setSoldOpen(true)}>
              <Check size={16} /> Sprzedane
            </Button>
          )}
          <Button variant="danger" onClick={remove}>
            <Trash2 size={16} />
          </Button>
        </div>
      </div>

      <input
        value={draft.name}
        onChange={(e) => update({ name: e.target.value })}
        placeholder="Nazwa produktu…"
        className="w-full bg-transparent text-2xl font-semibold tracking-[-0.02em] text-ink-900 placeholder:text-ink-300 focus:outline-none"
      />

      {/* Taby */}
      <div className="mt-4 flex gap-1 border-b border-ink-100">
        {(
          [
            ['detale', 'Szczegóły'],
            ['zdjecia', `Zdjęcia (${draft.photoIds.length + draft.generatedPhotoIds.length})`],
            ['opisy', `Opisy (${draft.descriptions.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={clsx(
              'border-b-2 px-4 py-2.5 text-sm font-semibold transition',
              tab === key
                ? 'border-brand-500 text-brand-600'
                : 'border-transparent text-ink-500 hover:text-ink-800',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="py-5">
        {tab === 'detale' && <DetailsTab draft={draft} update={update} accounts={accounts ?? []} />}
        {tab === 'zdjecia' && <PhotosTab draft={draft} update={update} />}
        {tab === 'opisy' && <DescriptionsTab draft={draft} update={update} />}
      </div>

      <SoldModal
        open={soldOpen}
        onClose={() => setSoldOpen(false)}
        product={draft}
        onSold={(patch) => {
          update(patch)
          setSoldOpen(false)
        }}
      />
    </div>
  )
}

/**
 * Tło zakładki wystawionego rozmiaru w kolorach kont: aktywna pełnym kolorem, pozostałe
 * przygaszonym odcieniem z obwódką. Kilka kont dzieli zakładkę na równe pasy.
 */
function sizeTabStyle(colors: string[], active: boolean): CSSProperties {
  const fill = (c: string) => (active ? c : `color-mix(in srgb, ${c} 28%, transparent)`)
  const stops = colors.flatMap((c, i) => [
    `${fill(c)} ${(i / colors.length) * 100}%`,
    `${fill(c)} ${((i + 1) / colors.length) * 100}%`,
  ])
  return {
    background: colors.length === 1 ? fill(colors[0]) : `linear-gradient(90deg, ${stops.join(', ')})`,
    boxShadow: active ? undefined : `inset 0 0 0 1px ${colors[0]}`,
  }
}

// ── Tryb modelu (wspolny blok + przelacznik rozmiarow) ───────────────────────
function DesignEditor({ designId }: { designId: string }) {
  const nav = useNavigate()
  const accounts = useLiveQuery(() => db.accounts.toArray(), [])
  const design = useLiveQuery(() => db.designs.get(designId), [designId])
  const members = useLiveQuery(
    () => db.products.where('designId').equals(designId).sortBy('createdAt'),
    [designId],
  )
  // Pasek rozmiarow pomija sprzedane rozmiary (wracaja do widoku tylko, gdy WSZYSTKIE
  // sa sprzedane — by edytor nie byl pusty). Patrz visibleSizes w lib/designs.
  const shownSizes = useMemo(() => visibleSizes(members ?? []), [members])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Product | null>(null)
  const [tab, setTab] = useState<'detale' | 'zdjecia' | 'opisy'>('detale')
  const [soldOpen, setSoldOpen] = useState(false)

  // Wystawiony rozmiar świeci kolorem konta (kilka kont — pasy kolorów).
  const listedIds = (m: Product) =>
    listedAccountIds(m, design ? effectiveListings(design.listings, members ?? []) : undefined)

  const designsById = useMemo(
    () => (design ? new Map([[design.id, design]]) : new Map<string, Design>()),
    [design],
  )

  // Trzymaj aktywny rozmiar wsrod widocznych (niesprzedanych). Gdy biezacy wypadnie
  // z widocznych — otwarcie modelu, ktorego pierwszy rozmiar jest sprzedany, albo
  // oznaczenie biezacego jako sprzedane — przeskocz na pierwszy widoczny.
  useEffect(() => {
    if (shownSizes.length && !shownSizes.some((m) => m.id === activeId)) {
      setActiveId(shownSizes[0].id)
    }
  }, [shownSizes, activeId])

  // Zasiej optymistyczny draft przy zmianie rozmiaru i pierwszym zaladowaniu modelu —
  // NIE przy kazdej edycji pola modelu (design.id jest stabilne), by nie zadeptywac
  // optymistycznego pisania.
  useEffect(() => {
    if (!activeId || !design || !members) return
    const m = members.find((x) => x.id === activeId)
    if (m) setDraft(resolveProduct(m, designsById))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, design?.id, members?.length])

  // Wybrany rozmiar zniknął (usunięty, także ostatni) — nie trzymaj jego starego draftu,
  // bo nagłówek pokazywałby status i „Sprzedane” rozmiaru, którego już nie ma.
  useEffect(() => {
    if (members && !members.some((m) => m.id === activeId)) setDraft(null)
  }, [members, activeId])

  // Pola cyklu życia sztuki zmienia też wybór ogłoszeń modelu (poza draftem) — dociągnij
  // je z bazy, żeby status, konto i okno sprzedaży nie pokazywały starego stanu.
  const live = members?.find((x) => x.id === activeId)
  useEffect(() => {
    if (!live) return
    setDraft((d) =>
      d && d.id === live.id
        ? {
            ...d,
            status: live.status,
            accountId: live.accountId,
            listedAt: live.listedAt,
            listedAtApprox: live.listedAtApprox,
            soldAt: live.soldAt,
          }
        : d,
    )
  }, [live?.id, live?.status, live?.accountId, live?.listedAt, live?.listedAtApprox, live?.soldAt])

  if (design === undefined && members === undefined) {
    return <div className="py-20 text-center text-ink-400">Wczytywanie…</div>
  }
  if (!design) {
    return (
      <div className="py-20 text-center">
        <p className="text-ink-500">Nie znaleziono modelu.</p>
        <Link to="/magazyn" className="btn-ghost mt-4 inline-flex">
          <ArrowLeft size={16} /> Wróć do magazynu
        </Link>
      </div>
    )
  }

  // Routing update: pola wspolne -> design, pola per-size -> aktywny produkt.
  const update: UpdateFn = (patch) => {
    setDraft((prev) => {
      if (!prev) return prev
      const p = typeof patch === 'function' ? patch(prev) : patch
      const shared: Record<string, unknown> = {}
      const perSize: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(p)) {
        if ((SHARED_FIELDS as readonly string[]).includes(k)) shared[k] = v
        else perSize[k] = v
      }
      if (Object.keys(shared).length)
        void patchEntity('designs', designId, shared as Partial<Design>)
      if (activeId && Object.keys(perSize).length)
        void patchEntity('products', activeId, perSize as Partial<Product>)
      return { ...prev, ...p }
    })
  }

  const addSize = async () => {
    const p = await addSizeToDesign(designId)
    setActiveId(p.id)
    setTab('detale')
  }
  const removeSize = async () => {
    if (!activeId) return
    const size = draft?.sizeLabel?.trim()
    const what = size ? `rozmiar ${size}` : 'ten rozmiar'
    if (!window.confirm(`Usunąć ${what}? Model, jego zdjęcia i opisy zostają.`)) return
    const deleted = await deleteProductCascade(activeId)
    // Model zostaje nawet bez rozmiarów; efekt wybierze pierwszy pozostały rozmiar, jeśli jest.
    setActiveId(null)
    setDraft(null)
    toastWithUndo(`Usunięto ${what}.`, deleted, what)
  }
  const dissolve = async () => {
    if (!window.confirm('Rozłączyć model? Każdy rozmiar dostanie własną kopię zdjęć i opisów.'))
      return
    await dissolveDesign(designId)
    nav('/magazyn')
  }
  const removeModel = async () => {
    const name = design.name.trim() || 'Bez nazwy'
    const sizes = members?.length ?? 0
    if (
      !window.confirm(
        `Usunąć CAŁY model „${name}”` +
          (sizes ? ` ze wszystkimi rozmiarami (${sizes})` : '') +
          ' razem ze zdjęciami i opisami?' +
          (sizes ? '\n\nŻeby usunąć tylko jeden rozmiar, użyj „Usuń ten rozmiar” pod nim.' : ''),
      )
    )
      return
    toastWithUndo(`Usunięto model „${name}”.`, await deleteDesignCascade(designId), `model „${name}”`)
    nav('/magazyn')
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <button onClick={() => nav('/magazyn')} className="btn-ghost btn-sm">
          <ArrowLeft size={15} /> Magazyn
        </button>
        <div className="flex flex-wrap items-center gap-2">
          {/* Na Vinted każda sztuka to osobne ogłoszenie — chip dotyczy wybranej sztuki. */}
          {draft && (
            <DesignListingPicker
              design={design}
              members={members ?? []}
              accounts={accounts ?? []}
              unit={draft}
            />
          )}
          {draft && (
            <Select
              value={draft.status}
              onChange={(e) => changeStatus(draft, e.target.value as ProductStatus, update)}
              className="w-40"
            >
              {statusOptionsFor(draft.status).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
          {draft && !requiresSaleModal(draft.status) && (
            <Button variant="soft" onClick={() => setSoldOpen(true)}>
              <Check size={16} /> Sprzedane
            </Button>
          )}
          {/* Bez rozmiarów nie ma komu dać kopii — rozłączenie usunęłoby model ze zdjęciami. */}
          {(members?.length ?? 0) > 0 && (
            <Button variant="ghost" onClick={dissolve}>
              <Unlink size={16} /> Rozłącz model
            </Button>
          )}
          <Button variant="danger" onClick={removeModel}>
            <Trash2 size={16} /> Usuń model
          </Button>
        </div>
      </div>

      {/* Pasek rozmiarów */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {shownSizes.map((m) => {
          const active = m.id === activeId
          const on = (accounts ?? []).filter((a) => listedIds(m).includes(a.id))
          // Zamówione — jeszcze nie dotarły do magazynu: przygaszone.
          const incoming = m.status === 'incoming'
          return (
            <button
              key={m.id}
              onClick={() => setActiveId(m.id)}
              title={
                on.length
                  ? `Wystawiony na: ${on.map((a) => a.name).join(', ')}`
                  : incoming
                    ? 'Zamówione — jeszcze nie w magazynie'
                    : undefined
              }
              style={on.length ? sizeTabStyle(on.map((a) => a.color), active) : undefined}
              className={clsx(
                'rounded-full px-3 py-1.5 text-sm font-medium transition',
                incoming && (active ? 'opacity-70' : 'opacity-40'),
                on.length
                  ? active
                    ? 'text-white shadow-sm'
                    : 'text-ink-800 hover:brightness-110'
                  : active
                    ? 'bg-brand-500 text-white'
                    : 'bg-ink-100 text-ink-600 hover:bg-ink-200',
              )}
            >
              {m.sizeLabel || 'rozmiar'}
            </button>
          )
        })}
        {(members?.length ?? 0) > 0 && (
          <button
            onClick={addSize}
            className="rounded-full bg-ink-100 px-3 py-1.5 text-sm font-medium text-ink-600 hover:bg-ink-200"
          >
            <Plus size={14} className="-mt-0.5 mr-1 inline" /> Dodaj rozmiar
          </button>
        )}
      </div>

      {members && members.length === 0 && (
        <EmptyDesign
          name={design.name}
          imageIds={[...design.photoIds, ...design.generatedPhotoIds]}
          descriptions={design.descriptions.length}
          onAddSize={addSize}
        />
      )}

      {(!members || members.length > 0) && (
      <>
      <input
        value={draft?.name ?? ''}
        onChange={(e) => update({ name: e.target.value })}
        placeholder="Nazwa modelu…"
        className="w-full bg-transparent text-2xl font-semibold tracking-[-0.02em] text-ink-900 placeholder:text-ink-300 focus:outline-none"
      />
      <p className="mt-1 text-xs text-ink-400">
        Nazwa, marka, kolor, materiał, zdjęcia i opisy są wspólne dla wszystkich rozmiarów.
        Rozmiar, cena, wystawienie i sprzedaż ustawiasz osobno dla każdego rozmiaru.
      </p>

      {/* Taby */}
      <div className="mt-4 flex gap-1 border-b border-ink-100">
        {draft &&
          (
            [
              ['detale', 'Szczegóły'],
              ['zdjecia', `Zdjęcia (${draft.photoIds.length + draft.generatedPhotoIds.length})`],
              ['opisy', `Opisy (${draft.descriptions.length})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={clsx(
                'border-b-2 px-4 py-2.5 text-sm font-semibold transition',
                tab === key
                  ? 'border-brand-500 text-brand-600'
                  : 'border-transparent text-ink-500 hover:text-ink-800',
              )}
            >
              {label}
            </button>
          ))}
      </div>

      <div className="py-5">
        {draft && tab === 'detale' && (
          <DetailsTab draft={draft} update={update} accounts={accounts ?? []} inDesign />
        )}
        {draft && tab === 'zdjecia' && <PhotosTab draft={draft} update={update} imageLink={{ designId }} />}
        {draft && tab === 'opisy' && <DescriptionsTab draft={draft} update={update} />}
      </div>
      </>
      )}

      {draft && (
        <SoldModal
          open={soldOpen}
          onClose={() => setSoldOpen(false)}
          product={{
            ...draft,
            name: `${design.name}${draft.sizeLabel ? ` — ${draft.sizeLabel}` : ''}`.trim(),
          }}
          onSold={(patch) => {
            update(patch)
            setSoldOpen(false)
          }}
        />
      )}

      {/* Usuń bieżący rozmiar */}
      {members && members.length > 0 && (
        <div className="mt-6 border-t border-ink-100 pt-4">
          <Button variant="ghost" className="text-red-500" onClick={removeSize}>
            <Trash2 size={16} /> Usuń ten rozmiar
          </Button>
        </div>
      )}
    </div>
  )
}

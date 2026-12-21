import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Link, useNavigate } from 'react-router-dom'
import { Camera, ClipboardList, FileSpreadsheet, Package, Plus, Search, Upload } from 'lucide-react'
import { db, putEntity, groupProducts, attachProductsToDesign } from '@/db/db'
import type { Product, ProductStatus } from '@/db/types'
import { uid } from '@/lib/id'
import { useSettings } from '@/state/settings'
import { DEFAULT_CONDITION, STATUS_OPTIONS } from '@/lib/constants'
import { filterInventoryItems, inventoryItems, statusCounts, toggleInSet, toggleTarget } from '@/lib/inventoryView'
import { accountLabel, usableDefaultAccount } from '@/lib/accounts'
import { Button, EmptyState, Select, TextInput, SectionTitle } from '@/components/ui'
import { toast } from '@/state/toast'
import { ImportStockModal } from '@/components/ImportStockModal'
import { ImportStockScreenshotModal } from '@/components/ImportStockScreenshotModal'
import { ResponsivePicker, OptionRow } from '@/components/Popover'
import { DesignCard } from '@/components/inventory/DesignCard'
import { GroupModal } from '@/components/inventory/GroupModal'
import { ProductCard } from '@/components/inventory/ProductCard'

export function Inventory() {
  const nav = useNavigate()
  const settings = useSettings((s) => s.settings)
  // Sort by createdAt (stable) — NOT updatedAt — so an in-place status/account change
  // doesn't yank the just-edited card to the top mid-burst.
  const products = useLiveQuery(() => db.products.orderBy('createdAt').reverse().toArray(), [])
  const accounts = useLiveQuery(() => db.accounts.toArray(), [])
  const designs = useLiveQuery(() => db.designs.toArray(), [])
  const designsById = useMemo(
    () => new Map((designs ?? []).map((d) => [d.id, d])),
    [designs],
  )

  const items = useMemo(() => inventoryItems(products ?? [], designsById), [products, designsById])

  const [q, setQ] = useState('')
  const [status, setStatus] = useState<ProductStatus | 'all'>('all')
  const [accountId, setAccountId] = useState<string>('all')
  const [importOpen, setImportOpen] = useState(false)
  const [screenshotOpen, setScreenshotOpen] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  // Opcjonalny model docelowy: gdy zaznaczony, akcja DODAJE produkty do niego
  // zamiast tworzyc nowy. Tylko jeden naraz (radio-like).
  const [targetDesignId, setTargetDesignId] = useState<string | null>(null)
  const [groupOpen, setGroupOpen] = useState(false)
  const [attaching, setAttaching] = useState(false)

  const toggleSelect = (id: string) => setSelected((s) => toggleInSet(s, id))
  const toggleTargetDesign = (id: string) => setTargetDesignId((cur) => toggleTarget(cur, id))
  const exitSelect = () => {
    setSelecting(false)
    setSelected(new Set())
    setTargetDesignId(null)
  }

  const attachToModel = async () => {
    if (!targetDesignId || selected.size < 1 || attaching) return
    setAttaching(true)
    try {
      await attachProductsToDesign(targetDesignId, [...selected])
      toast.success('Dodano do modelu 🧩')
      exitSelect()
      nav(`/magazyn/model/${targetDesignId}`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Nie udało się dodać do modelu.')
    } finally {
      setAttaching(false)
    }
  }

  const filtered = useMemo(
    () => filterInventoryItems(items, q, { status, accountId }),
    [items, status, accountId, q],
  )

  const createProduct = async () => {
    const now = Date.now()
    const p: Product = {
      id: uid(),
      name: '',
      condition: DEFAULT_CONDITION,
      currency: settings?.currency ?? 'PLN',
      quantity: 1,
      status: 'in_stock',
      accountId: usableDefaultAccount(accounts, settings?.defaultAccountId),
      photoIds: [],
      generatedPhotoIds: [],
      descriptions: [],
      tags: [],
      createdAt: now,
      updatedAt: now,
    }
    await putEntity('products', p)
    nav(`/magazyn/${p.id}`)
  }

  const counts = useMemo(() => statusCounts(products ?? []), [products])

  return (
    <div>
      <SectionTitle
        title="Magazyn"
        subtitle={`${products?.length ?? 0} przedmiotów · ${counts.in_stock ?? 0} w magazynie · ${counts.listed ?? 0} wystawionych`}
        right={
          <div className="flex flex-wrap gap-2">
            {selecting ? (
              <>
                <Button variant="ghost" onClick={exitSelect}>Anuluj</Button>
                {targetDesignId ? (
                  <Button disabled={selected.size < 1 || attaching} onClick={attachToModel}>
                    {attaching ? 'Dodaję…' : `Dodaj do modelu (${selected.size})`}
                  </Button>
                ) : (
                  <Button disabled={selected.size < 2} onClick={() => setGroupOpen(true)}>
                    Połącz w model ({selected.size})
                  </Button>
                )}
              </>
            ) : (
              <Button variant="ghost" onClick={() => setSelecting(true)}>Połącz</Button>
            )}
            {!selecting && (
              <Link to="/wystaw" className="btn-ghost" title="Do wystawienia">
                <ClipboardList size={16} /> <span className="btn-label">Do wystawienia</span>
              </Link>
            )}
            <ResponsivePicker
              title="Importuj stan"
              trigger={({ ref, toggle, aria }) => (
                <button ref={ref} type="button" onClick={toggle} className="btn-ghost" title="Importuj stan" {...aria}>
                  <Upload size={16} /> <span className="btn-label">Importuj stan</span>
                </button>
              )}
            >
              {(close) => (
                <div role="menu" aria-label="Importuj stan">
                  <OptionRow
                    onClick={() => {
                      close()
                      setImportOpen(true)
                    }}
                  >
                    <FileSpreadsheet size={16} className="text-ink-500" /> Z pliku (CSV / XLSX)
                  </OptionRow>
                  <OptionRow
                    onClick={() => {
                      close()
                      setScreenshotOpen(true)
                    }}
                  >
                    <Camera size={16} className="text-ink-500" /> Ze zrzutu ekranu (AI)
                  </OptionRow>
                </div>
              )}
            </ResponsivePicker>
            <Button onClick={createProduct}>
              <Plus size={16} /> Dodaj produkt
            </Button>
          </div>
        }
      />

      {selecting && (
        <p className="mb-3 rounded-xl bg-brand-50 px-4 py-2.5 text-sm text-brand-700 ring-1 ring-brand-100">
          {targetDesignId
            ? 'Zaznaczone produkty trafią do wybranego modelu. Odznacz model, aby zamiast tego utworzyć nowy.'
            : 'Zaznacz produkty, a opcjonalnie jeden istniejący model — produkty dołączą do niego zamiast tworzyć nowy.'}
        </p>
      )}

      {/* Filtry */}
      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
          <TextInput
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Szukaj po nazwie, marce, rozmiarze, tagach…"
            className="bg-surface pl-9 shadow-card"
          />
        </div>
        <Select value={status} onChange={(e) => setStatus(e.target.value as ProductStatus | 'all')} className="bg-surface shadow-card sm:w-44">
          <option value="all">Wszystkie aktywne</option>
          {STATUS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
        {accounts && accounts.length > 0 && (
          <Select value={accountId} onChange={(e) => setAccountId(e.target.value)} className="bg-surface shadow-card sm:w-44">
            <option value="all">Wszystkie konta</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {accountLabel(a)}
              </option>
            ))}
          </Select>
        )}
      </div>

      {products && products.length === 0 ? (
        <EmptyState
          icon={<Package size={40} />}
          title="Magazyn jest pusty"
          description="Dodaj pierwszy produkt — uzupełnij dane, wgraj zdjęcia, wygeneruj zdjęcia na modelce i opisy."
          action={
            <Button onClick={createProduct}>
              <Plus size={16} /> Dodaj produkt
            </Button>
          }
        />
      ) : filtered.length === 0 ? (
        <p className="card px-4 py-10 text-center text-sm text-ink-400">
          Brak produktów pasujących do filtrów.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {filtered.map((it) =>
            it.kind === 'single' ? (
              <ProductCard
                key={it.product.id}
                product={it.product}
                accounts={accounts ?? []}
                selecting={selecting}
                selected={selected.has(it.product.id)}
                onToggle={() => toggleSelect(it.product.id)}
                onOpen={() => nav(`/magazyn/${it.product.id}`)}
              />
            ) : (
              <DesignCard
                key={it.design.id}
                design={it.design}
                members={it.members}
                allMembers={it.allMembers}
                cover={it.cover}
                selecting={selecting}
                selected={targetDesignId === it.design.id}
                accounts={accounts ?? []}
                onToggle={() => toggleTargetDesign(it.design.id)}
                onOpen={() => nav(`/magazyn/model/${it.design.id}`)}
              />
            ),
          )}
        </div>
      )}
      <ImportStockModal open={importOpen} onClose={() => setImportOpen(false)} />
      <ImportStockScreenshotModal open={screenshotOpen} onClose={() => setScreenshotOpen(false)} />
      {groupOpen && (
        <GroupModal
          products={(products ?? []).filter((p) => selected.has(p.id))}
          onClose={() => setGroupOpen(false)}
          onConfirm={async (primaryId) => {
            try {
              const design = await groupProducts([...selected], primaryId)
              toast.success('Połączono w model 🧩')
              setGroupOpen(false)
              exitSelect()
              nav(`/magazyn/model/${design.id}`)
            } catch (e) {
              toast.error(e instanceof Error ? e.message : 'Nie udało się połączyć.')
            }
          }}
        />
      )}
    </div>
  )
}

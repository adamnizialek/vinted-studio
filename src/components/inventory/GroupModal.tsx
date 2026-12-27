import { useState } from 'react'
import type { Product } from '@/db/types'
import { coverImageIdOf } from '@/lib/listing'
import { Button, Modal } from '@/components/ui'
import { Thumb } from '@/components/ImageView'

/** „Połącz w jeden model" — wybór produktu głównego dla zaznaczonych sztuk. */
export function GroupModal({ products, onClose, onConfirm }: {
  products: Product[]
  onClose: () => void
  onConfirm: (primaryId: string) => void | Promise<void>
}) {
  const [primaryId, setPrimaryId] = useState(products[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  return (
    <Modal
      open
      onClose={onClose}
      title="Połącz w jeden model"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Anuluj</Button>
          <Button
            disabled={!primaryId || busy}
            onClick={async () => {
              if (busy) return
              setBusy(true)
              try {
                await onConfirm(primaryId)
              } finally {
                setBusy(false)
              }
            }}
          >
            {busy ? 'Łączę…' : 'Połącz'}
          </Button>
        </div>
      }
    >
      <div className="space-y-2">
        <p className="text-sm text-ink-500">
          Wybierz produkt główny — jego nazwa, zdjęcia i opisy staną się wspólne dla modelu.
        </p>
        {products.map((p) => (
          <label
            key={p.id}
            className="flex cursor-pointer items-center gap-3 rounded-xl p-2 ring-1 ring-ink-100 hover:bg-ink-50"
          >
            <input
              type="radio"
              name="primary"
              checked={primaryId === p.id}
              onChange={() => setPrimaryId(p.id)}
            />
            <Thumb imageId={coverImageIdOf(p)} className="h-12 w-12 rounded-lg object-cover" />
            <div className="min-w-0">
              <p className="truncate font-medium text-ink-900">{p.name || 'Bez nazwy'}</p>
              <p className="truncate text-xs text-ink-400">
                {[p.brand, p.sizeLabel].filter(Boolean).join(' · ') || '—'}
              </p>
            </div>
          </label>
        ))}
      </div>
    </Modal>
  )
}

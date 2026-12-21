import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Download, Loader2, Sparkles, Star, X } from 'lucide-react'
import clsx from 'clsx'
import { deleteEntity } from '@/db/db'
import type { Product } from '@/db/types'
import { toast } from '@/state/toast'
import { coverImageIdOf } from '@/lib/listing'
import { addImageFromFile, getImageBlob } from '@/lib/images'
import { Thumb } from '@/components/ImageView'
import { shareOrDownload } from '@/lib/share'
import { FileDrop } from '@/components/FileDrop'
import type { UpdateFn } from './shared'

// ── Zdjęcia ──────────────────────────────────────────────────────────────────
export function PhotosTab({ draft, update, imageLink }: { draft: Product; update: UpdateFn; imageLink?: { productId?: string; designId?: string } }) {
  const [busy, setBusy] = useState(false)

  const addPhotos = async (files: File[]) => {
    setBusy(true)
    try {
      const ids: string[] = []
      for (const f of files) {
        const rec = await addImageFromFile(f, 'product', imageLink ?? { productId: draft.id })
        ids.push(rec.id)
      }
      // Forma funkcyjna — łączymy z najświeższym stanem (zdjęcia kodują się asynchronicznie).
      update((prev) => ({ photoIds: [...prev.photoIds, ...ids] }))
    } finally {
      setBusy(false)
    }
  }

  const removePhoto = async (id: string, kind: 'orig' | 'gen') => {
    await deleteEntity('images', id)
    update((prev) => ({
      ...(kind === 'orig'
        ? { photoIds: prev.photoIds.filter((x) => x !== id) }
        : { generatedPhotoIds: prev.generatedPhotoIds.filter((x) => x !== id) }),
      // Usuwając okładkę, czyść wskaźnik (fallback i tak złapie pierwsze zdjęcie).
      ...(prev.coverImageId === id ? { coverImageId: undefined } : {}),
    }))
  }

  // Okładka tylko dla produktów samodzielnych — w modelu karta zbiorcza i tak
  // pokazuje pierwsze wspólne zdjęcie, więc per-rozmiarowa okładka byłaby martwa.
  const showCover = !imageLink?.designId
  const cover = coverImageIdOf(draft)

  return (
    <div className="space-y-6">
      <div>
        <div className="mb-2 flex items-center justify-between">
          <p className="label !mb-0">Oryginalne zdjęcia ({draft.photoIds.length})</p>
        </div>
        <FileDrop onFiles={addPhotos} disabled={busy} />
        {draft.photoIds.length > 0 && (
          <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
            {draft.photoIds.map((id) => (
              <PhotoCell
                key={id}
                id={id}
                name={draft.name}
                onRemove={() => removePhoto(id, 'orig')}
                isCover={showCover && cover === id}
                onSetCover={showCover ? () => update({ coverImageId: id }) : undefined}
              />
            ))}
          </div>
        )}
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <p className="label !mb-0">Zdjęcia na modelce AI ({draft.generatedPhotoIds.length})</p>
          <Link to={`/studio/${draft.id}`} className="btn-soft btn-sm">
            <Sparkles size={14} /> Generuj w Studio
          </Link>
        </div>
        {draft.generatedPhotoIds.length === 0 ? (
          <p className="rounded-xl bg-ink-50 px-4 py-6 text-center text-sm text-ink-400">
            Brak zdjęć na modelce. Otwórz Studio, by ubrać produkt na modelce AI.
          </p>
        ) : (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {draft.generatedPhotoIds.map((id) => (
              <PhotoCell
                key={id}
                id={id}
                ai
                name={draft.name}
                onRemove={() => removePhoto(id, 'gen')}
                isCover={showCover && cover === id}
                onSetCover={showCover ? () => update({ coverImageId: id }) : undefined}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function PhotoCell({
  id,
  onRemove,
  ai,
  isCover,
  onSetCover,
  name,
}: {
  id: string
  onRemove: () => void
  ai?: boolean
  isCover?: boolean
  onSetCover?: () => void
  name?: string
}) {
  const [downloading, setDownloading] = useState(false)

  // Pobiera PEŁNY blob (lokalny lub doczytany leniwie z R2) i zapisuje go jako plik.
  // Siatka pokazuje tylko miniaturę 320 px (`Thumb`); na telefonie jedynym sposobem
  // na „pobranie" było przytrzymanie zdjęcia → „Zapisz", co zapisywało właśnie tę
  // miniaturę w bardzo niskiej rozdzielczości. Ten przycisk daje pełny zapisany blob:
  // zdjęcia AI w pełnym 2K/4K, oryginały w ~1600 px (uploady skalujemy przy imporcie).
  const download = async () => {
    if (downloading) return
    setDownloading(true)
    try {
      const blob = await getImageBlob(id)
      if (!blob) {
        toast.error('Nie udało się pobrać pełnego zdjęcia. Sprawdź połączenie i spróbuj ponownie.')
        return
      }
      const ext = blob.type === 'image/png' ? 'png' : 'jpg'
      const filename = `vinted-${name || 'zdjecie'}-${id.slice(0, 6)}.${ext}`
      const file = new File([blob], filename, { type: blob.type || 'image/jpeg' })
      if (!(await shareOrDownload([file]))) toast.info('Zdjęcie gotowe: stuknij jeszcze raz, żeby je zapisać.')
    } catch {
      toast.error('Nie udało się pobrać zdjęcia.')
    } finally {
      setDownloading(false)
    }
  }

  return (
    <div className="group relative overflow-hidden rounded-xl bg-ink-100">
      <Thumb imageId={id} className="aspect-square w-full object-cover" />
      {ai && (
        <span className="badge absolute left-1.5 top-1.5 bg-brand-500 text-white">
          <Sparkles size={11} /> AI
        </span>
      )}
      {onSetCover && (
        <button
          onClick={onSetCover}
          title={isCover ? 'Okładka' : 'Ustaw jako okładkę'}
          className={clsx(
            'absolute bottom-1.5 left-1.5 rounded-lg p-1 text-white transition',
            isCover ? 'bg-amber-500' : 'bg-black/50 opacity-0 group-hover:opacity-100',
          )}
        >
          <Star size={13} fill={isCover ? 'currentColor' : 'none'} />
        </button>
      )}
      {/* Zawsze widoczny (nie chowamy za :hover) — na dotyku nie ma kursora, a to
          właśnie mobilni użytkownicy potrzebują pełnej rozdzielczości zamiast
          przytrzymania miniatury. */}
      <button
        onClick={download}
        disabled={downloading}
        title={ai ? 'Pobierz w pełnej rozdzielczości' : 'Pobierz zdjęcie'}
        aria-label={ai ? 'Pobierz w pełnej rozdzielczości' : 'Pobierz zdjęcie'}
        className="absolute bottom-1.5 right-1.5 rounded-lg bg-black/50 p-1 text-white transition hover:bg-black/70 disabled:opacity-60"
      >
        {downloading ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
      </button>
      <button
        onClick={onRemove}
        className="absolute right-1.5 top-1.5 rounded-lg bg-black/50 p-1 text-white opacity-0 transition group-hover:opacity-100"
      >
        <X size={13} />
      </button>
    </div>
  )
}

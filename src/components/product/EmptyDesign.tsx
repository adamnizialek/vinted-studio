import { Plus } from 'lucide-react'
import { Thumb } from '@/components/ImageView'
import { Button } from '@/components/ui'

// Model bez żadnego rozmiaru (np. po usunięciu ostatniego): zdjęcia i opisy zostają,
// czekając na nowy rozmiar. Cały model usuwa tylko „Usuń model” u góry.
export function EmptyDesign({ name, imageIds, descriptions, onAddSize }: {
  name: string; imageIds: string[]; descriptions: number; onAddSize: () => void
}) {
  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink-900">{name || 'Bez nazwy'}</h1>
      <div className="mt-4 rounded-2xl border border-dashed border-ink-200 p-5">
        <p className="font-semibold text-ink-800">Ten model nie ma teraz żadnego rozmiaru.</p>
        <p className="mt-1 text-sm text-ink-500">
          Zdjęcia ({imageIds.length}) i opisy ({descriptions}) zostały. Dodaj rozmiar, kiedy znów
          będzie na stanie.
        </p>
        {imageIds.length > 0 && (
          <div className="mt-4 grid grid-cols-4 gap-2 sm:grid-cols-6">
            {imageIds.slice(0, 12).map((id) => (
              <Thumb key={id} imageId={id} className="aspect-square w-full rounded-lg object-cover" />
            ))}
          </div>
        )}
        <Button className="mt-4" onClick={onAddSize}>
          <Plus size={16} /> Dodaj rozmiar
        </Button>
      </div>
    </div>
  )
}

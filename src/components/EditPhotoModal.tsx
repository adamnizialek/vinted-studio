import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Loader2, Wand2, X } from 'lucide-react'
import { db } from '@/db/db'
import type { Product } from '@/db/types'
import { useSettings } from '@/state/settings'
import { toast } from '@/state/toast'
import { DEFAULT_IMAGE_MODEL, DEFAULT_IMAGE_RESOLUTION, estimateImageCostUsd } from '@/lib/constants'
import { buildEditPrompt, EDIT_PRESETS } from '@/lib/prompts'
import { generateImage, MAX_BASE64_CHARS } from '@/lib/gemini'
import { resolutionForEdit } from '@/lib/images'
import { toInline } from '@/lib/inlineImage'
import { saveGeneratedToTarget } from '@/lib/generatedPhotos'
import { Button, Field, Modal, TextArea } from '@/components/ui'
import { FullImage } from '@/components/ImageView'

/**
 * Edycja istniejącego zdjęcia ("Edytuj z AI") — własne flagi/AbortController,
 * niezależne od głównej generacji (modal i tak blokuje tło backdropem).
 * Montowany tylko na czas edycji: każde otwarcie startuje z pustą instrukcją.
 */
export function EditPhotoModal({
  editTarget,
  product,
  onClose,
}: {
  editTarget: string
  product: Product | undefined
  onClose: () => void
}) {
  const { settings, bumpImageCount } = useSettings()
  const [editInstruction, setEditInstruction] = useState('')
  const [editBusy, setEditBusy] = useState(false)
  const [editController, setEditController] = useState<AbortController | null>(null)

  // Zdjęcie wybrane do edycji + koszt w lockstep z tym, co realnie wyślemy
  // (model z ustawień + rozdzielczość WYWODZONA ZE ŹRÓDŁA, nigdy poniżej oryginału).
  const editSource = useLiveQuery(() => db.images.get(editTarget), [editTarget])
  // Gdy źródło niewczytane, editResolution NIE jest nigdzie konsumowane (editCost jest
  // null, a runEdit wychodzi wcześniej) — placeholder, nie realny fallback z ustawień.
  const editResolution = editSource
    ? resolutionForEdit(editSource.width, editSource.height)
    : DEFAULT_IMAGE_RESOLUTION
  // Koszt pokazujemy dopiero, gdy źródło się wczyta — inaczej na jeden tick mignąłby
  // koszt z rozdzielczości z ustawień zamiast wyprowadzonej ze źródła (mylące dla 4K).
  const editCost = editSource
    ? estimateImageCostUsd(settings?.imageModel ?? DEFAULT_IMAGE_MODEL, editResolution).toFixed(3)
    : null

  const runEdit = async () => {
    if (editBusy) return // re-entrancy: nie zlecaj drugiej (płatnej) edycji w trakcie pierwszej
    if (!editSource || !product) return
    if (!settings?.geminiApiKey) return toast.error('Dodaj klucz API w Ustawieniach.')
    const instruction = editInstruction.trim()
    if (!instruction) return toast.error('Opisz, co zmienić na zdjęciu.')

    const ac = new AbortController()
    setEditController(ac)
    // Ustaw busy PRZED odczytem źródła (wielomegabajtowy blob + base64): inaczej w oknie
    // tego awaitu przycisk pozostaje aktywny i szybki podwójny tap zleca DWIE płatne edycje.
    setEditBusy(true)
    try {
      const inl = await toInline(editTarget)
      if (!inl) {
        toast.error('Nie udało się wczytać zdjęcia źródłowego. Sprawdź połączenie i spróbuj ponownie.')
        return
      }
      // Pełne 2K/4K PNG w base64 (+~33%) może przekroczyć limit inline Gemini — czytelny
      // komunikat zamiast surowego HTTP 400, bez naliczania kosztu.
      if (inl.base64.length > MAX_BASE64_CHARS) {
        toast.error('To zdjęcie jest zbyt duże, aby edytować je w pełnej rozdzielczości.')
        return
      }
      const prompt = buildEditPrompt({ instruction, isTryOn: !!editSource.meta?.modelId })
      const { images } = await generateImage(prompt, [inl], {
        apiKey: settings.geminiApiKey,
        model: settings.imageModel,
        resolution: editResolution,
        // Celowo BEZ aspectRatio — model dziedziczy kształt źródła (pewniejsze niż wymuszanie).
        signal: ac.signal,
        // Każda edycja jest płatna — nie ryzykuj podwójnego naliczenia po timeoucie.
        retryTimeout: false,
      })
      await bumpImageCount(images.length)
      let lowRes = false
      for (const img of images) {
        const rec = await saveGeneratedToTarget(
          product,
          img,
          {
            modelId: editSource.meta?.modelId,
            prompt,
            imageModel: settings.imageModel,
            sourceImageIds: [editTarget],
            editedFromId: editTarget,
            editInstruction: instruction,
          },
          { insertAfter: editTarget },
        )
        if (Math.max(rec.width, rec.height) < 2000) lowRes = true
      }
      toast.success('Zapisano edytowane zdjęcie ✨')
      // gemini-3.1-flash-image bywa, że ignoruje imageSize i zwraca ~1K — ostrzeż
      // (nie ponawiaj automatycznie: redo = podwójny koszt).
      if (lowRes)
        toast.info(
          'Uwaga: wynik ma mniej niż 2K. Dla Vinted wybierz model „gemini-3-pro-image” w Ustawieniach.',
        )
      onClose()
    } catch (e) {
      if (ac.signal.aborted) toast.info('Anulowano edycję.')
      else toast.error(e instanceof Error ? e.message : 'Błąd edycji.')
    } finally {
      setEditBusy(false)
      setEditController(null)
    }
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!editBusy) onClose()
      }}
      size="md"
      title="Edytuj zdjęcie z AI"
      footer={
        <div className="flex items-center justify-between gap-2">
          {editBusy ? (
            <Button variant="ghost" onClick={() => editController?.abort()}>
              <X size={16} /> Anuluj
            </Button>
          ) : (
            <span />
          )}
          <Button onClick={runEdit} disabled={editBusy || !editInstruction.trim()}>
            {editBusy ? <Loader2 size={16} className="animate-spin-slow" /> : <Wand2 size={16} />}
            Generuj{editCost ? ` (≈ $${editCost})` : ''}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <FullImage imageId={editTarget} className="h-24 w-auto rounded-xl object-cover" />
          <p className="text-sm text-ink-500">
            Opisz, co zmienić. Reszta zdjęcia (modelka, ubranie, kadr) zostanie bez zmian.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {EDIT_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setEditInstruction(p.instruction)}
              className="rounded-full bg-ink-100 px-3 py-1.5 text-xs font-medium text-ink-700 transition hover:bg-ink-200"
            >
              {p.label}
            </button>
          ))}
        </div>

        <Field label="Co zmienić?">
          <TextArea
            rows={3}
            value={editInstruction}
            onChange={(e) => setEditInstruction(e.target.value)}
            placeholder="np. zmień tło na jasne studio, rozjaśnij światło…"
          />
        </Field>

        <p className="text-xs text-ink-400">
          Powstanie nowe zdjęcie obok oryginału (oryginał zostaje). Płatne API
          {editCost ? ` ≈ $${editCost}` : ''}.
        </p>
      </div>
    </Modal>
  )
}

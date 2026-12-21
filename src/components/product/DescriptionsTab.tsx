import { useState } from 'react'
import { Check, Copy, Loader2, RefreshCw, Star, Trash2, Wand2, X } from 'lucide-react'
import clsx from 'clsx'
import type { AppSettings, DescriptionCandidate, Product, SavedDescription } from '@/db/types'
import { removeCandidate, upsertCandidate } from '@/lib/descriptions'
import { uid } from '@/lib/id'
import { useSettings } from '@/state/settings'
import { toast } from '@/state/toast'
import { DESCRIPTION_STYLES, DESCRIPTION_SYSTEM, buildDescriptionPrompt, styleById } from '@/lib/prompts'
import { generateText } from '@/lib/gemini'
import { copyText } from '@/lib/share'
import { Button, TextArea } from '@/components/ui'
import type { UpdateFn } from './shared'

// ── Opisy ──────────────────────────────────────────────────────────────────
/** Wykonuje jedno generowanie opisu dla danego stylu (wspolny kod dla „Generuj”
 *  i „Generuj ponownie”). */
async function generateForStyle(
  style: NonNullable<ReturnType<typeof styleById>>,
  draft: Product,
  settings: AppSettings,
): Promise<DescriptionCandidate> {
  const text = await generateText(buildDescriptionPrompt(draft, style, settings), {
    apiKey: settings.geminiApiKey,
    model: settings.textModel,
    system: DESCRIPTION_SYSTEM,
    temperature: 1.0,
  })
  return { styleId: style.id, styleLabel: style.label, text }
}

export function DescriptionsTab({ draft, update }: { draft: Product; update: UpdateFn }) {
  const settings = useSettings((s) => s.settings)
  const [selected, setSelected] = useState<string[]>(['zwiezly', 'casual', 'szczegolowy'])
  // Propozycje sa teraz TRWALE na produkcie — nie gina przy zmianie zakladki/nawigacji.
  const candidates = draft.descriptionCandidates ?? []
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [regenId, setRegenId] = useState<string | null>(null)

  const toggle = (idStyle: string) =>
    setSelected((s) => (s.includes(idStyle) ? s.filter((x) => x !== idStyle) : [...s, idStyle]))

  const generate = async () => {
    if (!settings?.geminiApiKey) return toast.error('Dodaj klucz API w Ustawieniach.')
    if (!draft.name.trim()) return toast.error('Najpierw podaj nazwę produktu.')
    if (selected.length === 0) return toast.error('Zaznacz co najmniej jeden styl.')
    setBusy(true)
    update({ descriptionCandidates: [] })
    try {
      for (let i = 0; i < selected.length; i++) {
        const style = styleById(selected[i])!
        setProgress(`Generuję: ${style.label} (${i + 1}/${selected.length})…`)
        const c = await generateForStyle(style, draft, settings)
        update((prev) => ({
          descriptionCandidates: upsertCandidate(prev.descriptionCandidates ?? [], c),
        }))
      }
      toast.success('Gotowe! Wybierz i zapisz najlepsze opisy.')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Błąd generowania.')
    } finally {
      setBusy(false)
      setProgress('')
    }
  }

  const regenerate = async (styleId: string) => {
    if (!settings?.geminiApiKey) return toast.error('Dodaj klucz API w Ustawieniach.')
    if (!draft.name.trim()) return toast.error('Najpierw podaj nazwę produktu.')
    const style = styleById(styleId)
    if (!style) return
    setRegenId(styleId)
    try {
      const c = await generateForStyle(style, draft, settings)
      update((prev) => ({
        descriptionCandidates: upsertCandidate(prev.descriptionCandidates ?? [], c),
      }))
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Błąd generowania.')
    } finally {
      setRegenId(null)
    }
  }

  const editCandidate = (c: DescriptionCandidate, text: string) =>
    update((prev) => ({
      descriptionCandidates: upsertCandidate(prev.descriptionCandidates ?? [], { ...c, text }),
    }))

  const discardCandidate = (styleId: string) =>
    update((prev) => ({
      descriptionCandidates: removeCandidate(prev.descriptionCandidates ?? [], styleId),
    }))

  const saveCandidate = (c: DescriptionCandidate) => {
    update((prev) => {
      const desc: SavedDescription = {
        id: uid(),
        styleId: c.styleId,
        styleLabel: c.styleLabel,
        text: c.text,
        active: prev.descriptions.length === 0,
        createdAt: Date.now(),
      }
      return {
        descriptions: [...prev.descriptions, desc],
        descriptionCandidates: removeCandidate(prev.descriptionCandidates ?? [], c.styleId),
      }
    })
    toast.success('Zapisano opis do produktu.')
  }

  const setActive = (descId: string) =>
    update((prev) => ({
      descriptions: prev.descriptions.map((d) => ({ ...d, active: d.id === descId })),
    }))

  const removeDesc = (descId: string) =>
    update((prev) => ({ descriptions: prev.descriptions.filter((d) => d.id !== descId) }))

  return (
    <div className="space-y-5">
      <div className="card p-5">
        <p className="label">Wybierz style do wygenerowania</p>
        <div className="flex flex-wrap gap-2">
          {DESCRIPTION_STYLES.map((s) => (
            <button
              key={s.id}
              onClick={() => toggle(s.id)}
              title={s.hint}
              className={clsx(
                'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium transition',
                selected.includes(s.id)
                  ? 'bg-brand-500 text-white'
                  : 'bg-ink-100 text-ink-600 hover:bg-ink-200',
              )}
            >
              <span>{s.emoji}</span>
              {s.label}
            </button>
          ))}
        </div>
        <div className="mt-4 flex items-center gap-3">
          <Button onClick={generate} disabled={busy || regenId !== null}>
            {busy ? <Loader2 size={16} className="animate-spin-slow" /> : <Wand2 size={16} />}
            Generuj opisy
          </Button>
          {progress && <span className="text-sm text-ink-500">{progress}</span>}
        </div>
      </div>

      {/* Kandydaci */}
      {candidates.length > 0 && (
        <div className="space-y-3">
          <p className="label">Propozycje (edytuj i zapisz)</p>
          {candidates.map((c) => (
            <div key={c.styleId} className="card p-4">
              <div className="mb-2 flex items-center justify-between">
                <span className="chip">{styleById(c.styleId)?.emoji} {c.styleLabel}</span>
                <div className="flex gap-1">
                  <button
                    className="btn-ghost btn-sm"
                    onClick={() => regenerate(c.styleId)}
                    disabled={busy || regenId !== null}
                    title="Generuj ten styl ponownie"
                  >
                    {regenId === c.styleId ? (
                      <Loader2 size={14} className="animate-spin-slow" />
                    ) : (
                      <RefreshCw size={14} />
                    )}
                    Ponów
                  </button>
                  <button className="btn-ghost btn-sm" onClick={() => copyText(c.text)}>
                    <Copy size={14} /> Kopiuj
                  </button>
                  <button className="btn-primary btn-sm" onClick={() => saveCandidate(c)}>
                    <Check size={14} /> Zapisz
                  </button>
                  <button
                    className="btn-ghost btn-sm text-red-500"
                    onClick={() => discardCandidate(c.styleId)}
                    title="Odrzuć propozycję"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
              <TextArea rows={5} value={c.text} onChange={(e) => editCandidate(c, e.target.value)} />
            </div>
          ))}
        </div>
      )}

      {/* Zapisane */}
      <div className="space-y-3">
        <p className="label">Zapisane opisy ({draft.descriptions.length})</p>
        {draft.descriptions.length === 0 ? (
          <p className="rounded-xl bg-ink-50 px-4 py-6 text-center text-sm text-ink-400">
            Brak zapisanych opisów. Wygeneruj propozycje powyżej i zapisz te, które Ci pasują.
          </p>
        ) : (
          draft.descriptions.map((d) => (
            <div
              key={d.id}
              className={clsx('card p-4', d.active && 'ring-2 ring-brand-400')}
            >
              <div className="mb-2 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="chip">{styleById(d.styleId)?.emoji} {d.styleLabel}</span>
                  {d.active && <span className="badge bg-brand-100 text-brand-700">Aktywny</span>}
                </div>
                <div className="flex gap-1">
                  {!d.active && (
                    <button className="btn-ghost btn-sm" onClick={() => setActive(d.id)}>
                      <Star size={14} /> Ustaw aktywny
                    </button>
                  )}
                  <button className="btn-ghost btn-sm" onClick={() => copyText(d.text)}>
                    <Copy size={14} />
                  </button>
                  <button className="btn-ghost btn-sm text-red-500" onClick={() => removeDesc(d.id)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
              <p className="whitespace-pre-wrap text-sm text-ink-700">{d.text}</p>
            </div>
          ))
        )}
      </div>
    </div>
  )
}

import { useState } from 'react'
import { Coins, Eye, EyeOff, KeyRound, Loader2 } from 'lucide-react'
import type { AppSettings } from '@/db/types'
import { Button, Field, Select, TextInput } from '@/components/ui'
import {
  DEFAULT_IMAGE_RESOLUTION,
  estimateImageCostUsd,
  IMAGE_MODEL_OPTIONS,
  IMAGE_RESOLUTION_OPTIONS,
  TEXT_MODEL_OPTIONS,
  USD_PLN,
} from '@/lib/constants'

/** Zmiana jednego pola formularza ustawień (zapis dopiero przyciskiem „Zapisz”). */
export type SetSetting = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void

/** Karta „Gemini API”: klucz (z podglądem i testem połączenia) i modele. */
export function GeminiApiCard({
  form,
  set,
  onTest,
  testing,
}: {
  form: AppSettings
  set: SetSetting
  onTest: () => void
  testing: boolean
}) {
  const [showKey, setShowKey] = useState(false)
  return (
    <div className="card space-y-4 p-5">
      <div className="flex items-center gap-2 text-ink-900">
        <KeyRound size={18} className="text-brand-500" />
        <h3 className="font-bold">Gemini API</h3>
      </div>

      <Field
        label="Klucz API Gemini"
        hint={
          <>
            Pobierz bezpłatnie w{' '}
            <a className="text-brand-600 underline" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
              Google AI Studio → API keys
            </a>
            . Klucz nie jest nigdzie wysyłany poza Google. <b>Opisy tekstowe</b> działają na
            darmowym kluczu; <b>generowanie zdjęć</b> wymaga włączenia płatności — patrz niżej.
          </>
        }
      >
        <div className="flex gap-2">
          <div className="relative flex-1">
            <TextInput
              type={showKey ? 'text' : 'password'}
              value={form.geminiApiKey}
              onChange={(e) => set('geminiApiKey', e.target.value)}
              placeholder="AIza..."
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              onClick={() => setShowKey((v) => !v)}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700"
            >
              {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
          <Button variant="ghost" onClick={onTest} disabled={testing}>
            {testing ? <Loader2 size={16} className="animate-spin-slow" /> : 'Testuj'}
          </Button>
        </div>
      </Field>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Model tekstowy (opisy)" hint="Możesz wpisać dowolne ID modelu.">
          <TextInput
            list="text-models"
            value={form.textModel}
            onChange={(e) => set('textModel', e.target.value)}
          />
          <datalist id="text-models">
            {TEXT_MODEL_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </datalist>
        </Field>
        <Field
          label="Model obrazów (zdjęcia)"
          hint="Domyślnie gemini-3.1-flash-image. Stary 2.5-flash-image daje tylko 1024px (ryzyko blokady za niską jakość) i wygasa 02.10.2026."
        >
          <TextInput
            list="image-models"
            value={form.imageModel}
            onChange={(e) => set('imageModel', e.target.value)}
          />
          <datalist id="image-models">
            {IMAGE_MODEL_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </datalist>
        </Field>
        <Field
          label="Rozdzielczość zdjęć"
          hint="2K (~2048px) zalecane dla Vinted — znacznie ostrzejsze niż 1024px. Działa dla modeli Gemini 3."
        >
          <Select
            value={form.imageResolution ?? DEFAULT_IMAGE_RESOLUTION}
            onChange={(e) => set('imageResolution', e.target.value as typeof form.imageResolution)}
          >
            {IMAGE_RESOLUTION_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </div>
  )
}

/** Karta „Generowanie zdjęć i koszty”: jak odblokować płatne zdjęcia, warianty, licznik. */
export function ImageCostCard({ form, set }: { form: AppSettings; set: SetSetting }) {
  const perImageCost = estimateImageCostUsd(form.imageModel, form.imageResolution)
  const estCost = (form.imagesGenerated * perImageCost).toFixed(2)
  const estCostPln = (form.imagesGenerated * perImageCost * USD_PLN).toFixed(0)

  return (
    <div className="card space-y-4 p-5">
      <div className="flex items-center gap-2 text-ink-900">
        <Coins size={18} className="text-amber-500" />
        <h3 className="font-bold">Generowanie zdjęć i koszty</h3>
      </div>
      <div className="space-y-2 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
        <p>
          Generowanie obrazów przez Gemini API jest <b>płatne od pierwszego użycia</b> — w
          cenniku Google modele obrazów mają darmowy limit <b>zero</b>. Na kluczu bez włączonych
          płatności każda próba kończy się błędem 429; czekanie nic nie da.
        </p>
        <p>
          Żeby to odblokować: w{' '}
          <a
            className="underline"
            href="https://aistudio.google.com/apikey"
            target="_blank"
            rel="noreferrer"
          >
            Google AI Studio → API keys
          </a>{' '}
          otwórz projekt swojego klucza i włącz płatności (plan płatny / billing). Koszt
          orientacyjnie <b>${perImageCost.toFixed(3)}</b> za obraz przy <b>{form.imageModel}</b> @{' '}
          <b>{form.imageResolution}</b> — czyli ok. <b>{(perImageCost * USD_PLN).toFixed(2)} zł</b>.
        </p>
        <p>
          <b>Opisy, tytuły i ceny</b> działają normalnie na darmowym kluczu — płatność dotyczy
          wyłącznie zdjęć.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Wariantów na jedną generację" hint="Ile zdjęć generować naraz (więcej = wyższy koszt).">
          <Select value={form.imageVariants} onChange={(e) => set('imageVariants', Number(e.target.value))}>
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </Field>
        <div className="rounded-xl bg-ink-50 px-4 py-3 text-sm">
          <p className="text-ink-500">Wygenerowano dotąd</p>
          <p className="text-lg font-bold text-ink-900">
            {form.imagesGenerated} obrazów{' '}
            <span className="text-sm font-medium text-ink-400">
              ≈ ${estCost} (~{estCostPln} zł)
            </span>
          </p>
        </div>
      </div>
    </div>
  )
}

import type { AppSettings } from './types'
import { DEFAULT_IMAGE_RESOLUTION } from '@/lib/constants'
import { db, DEFAULT_SETTINGS } from './schema'
import { putEntity } from './writes'

// ---------------------------------------------------------------------------
// Ustawienia
// ---------------------------------------------------------------------------

/**
 * Migracje ustawień między wersjami schematu. Czysta funkcja (idempotentna) —
 * wynik jest stabilny przy ponownym wywołaniu i nie zależy od IndexedDB.
 */
export function migrateSettings(row: AppSettings): AppSettings {
  let next = row
  if ((next.schemaVersion ?? 1) < 2) {
    // v2: domyślny model obrazów -> gemini-3.1-flash-image @ 2K (wyższa rozdzielczość
    // dla Vinted). Migrujemy tylko użytkowników ze starego domyślnego 2.5-flash-image,
    // by nie nadpisać świadomego wyboru innego modelu.
    next = {
      ...next,
      imageModel:
        next.imageModel === 'gemini-2.5-flash-image'
          ? 'gemini-3.1-flash-image'
          : next.imageModel,
      imageResolution: next.imageResolution ?? DEFAULT_IMAGE_RESOLUTION,
      schemaVersion: 2,
    }
  }
  return next
}

/** Odczyt ustawień z domyślnymi wartościami (uzupełnia brakujące pola + migracje). */
export async function getSettings(): Promise<AppSettings> {
  const row = await db.settings.get('app')
  return migrateSettings({ ...DEFAULT_SETTINGS, ...(row ?? {}), id: 'app' })
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const current = await getSettings()
  const next: AppSettings = { ...current, ...patch, id: 'app' }
  return putEntity('settings', next)
}

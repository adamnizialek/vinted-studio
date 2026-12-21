// Czyste helpery współdzielone przez `groupProducts` i `attachProductsToDesign`
// (designs.ts): obie ścieżki robią z samodzielnego produktu członka modelu i scalają
// opisy do modelu w identyczny sposób. Bez dostępu do IndexedDB — testowalne wprost.

import type { Product, SavedDescription } from './types'

/**
 * Produkt jako członek modelu `designId`: pola wspólne (nazwa, marka, kolor, materiał,
 * kategoria, tagi, zdjęcia, opisy) są czyszczone, bo od teraz niesie je model. Pola
 * per-size (rozmiar, cena, stan, konto, ogłoszenia…) zostają bez zmian.
 */
export function asDesignMember(p: Product, designId: string, now: number): Product {
  return {
    ...p,
    designId,
    name: '',
    brand: undefined,
    color: undefined,
    material: undefined,
    category: undefined,
    tags: [],
    photoIds: [],
    generatedPhotoIds: [],
    // Okładka jest per-produkt i wskazuje własne zdjęcie — w modelu zdjęcia
    // są wspólne, więc czyścimy (inaczej zostałby wiszący wskaźnik po rozłączeniu).
    coverImageId: undefined,
    descriptions: [],
    updatedAt: now,
  }
}

/**
 * Scala opisy (dedup po id, pierwszy wygrywa, kolejność zachowana; każdy skopiowany).
 * Aktywny zostaje dokładnie opis `activeId`; gdy go nie podano — pierwszy scalony.
 */
export function mergeDescriptions(
  descriptions: SavedDescription[],
  activeId: string | undefined,
): SavedDescription[] {
  const seen = new Set<string>()
  const merged: SavedDescription[] = []
  for (const d of descriptions)
    if (!seen.has(d.id)) { seen.add(d.id); merged.push({ ...d }) }
  return merged.map((d, i) => ({
    ...d,
    active: activeId ? d.id === activeId : i === 0,
  }))
}

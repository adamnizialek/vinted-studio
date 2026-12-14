// Przygotowanie szkicu ogłoszenia w aplikacji (Gemini): tekst ze zdjęcia + faktów, zdjęcia
// (czyste zdjęcie produktu i opcjonalnie na modelce AI), cena z historii. Zapis w
// Design/Product.listingDraft — synchronizuje się jak reszta modelu. Wystawia właściciel ręcznie.

import { db, deleteEntity, patchEntity } from '@/db/db'
import type { AppSettings, ID, ListingDraft, Product, Sale } from '@/db/types'
import { DEFAULT_IMAGE_RESOLUTION, DEFAULT_TEXT_MODEL } from './constants'
import { extractFromImages, generateImage, type InlineImage } from './gemini'
import { addImageFromFile, blobToBase64, getImageBlob } from './images'
import { saveGeneratedToTarget } from './generatedPhotos'
import { buildPhotoPrompt, FIRST_DRAFT_SCENE, nextRelistScene, withRelistScene } from './prompts'
import {
  buildDraftPrompt,
  DRAFT_RESPONSE_SCHEMA,
  isCoverSize,
  lastListedAt,
  RELIST_COVER_MIN_PX,
  parseDraftResponse,
  relistCoverId,
  suggestDraftPrice,
  type DraftQueueItem,
  type DraftText,
} from './listingDraft'

/** Proporcje zdjęć szkicu — pionowe 3:4, jak siatka Vinted. */
const DRAFT_ASPECT = '3:4'
const DRAFT_ASPECT_HINT = 'vertical 3:4 portrait orientation'

/** Zdjęcia idą do prawdziwego ogłoszenia — pozytywnie (bez negacji, patrz buildEditPrompt). */
const TRUE_TO_ITEM_NOTE =
  'This photo goes into a real sale listing: show the item exactly as it is, with the same colour, shape, proportions, materials and details as in the product photo.'

export interface DraftRunOptions {
  settings: AppSettings
  /** Modelka AI do zdjęcia „na modelce”; brak = tylko czyste zdjęcie produktu. */
  modelId?: ID
  /** Napisz tytuł/opis od nowa (inaczej zostaje obecny tekst szkicu). */
  text: boolean
  /** Wygeneruj nowe zdjęcia (inaczej szkic bierze już istniejące zdjęcia AI). */
  photos: boolean
  /**
   * Nowy zestaw na kolejne wystawienie: okładka = zdjęcie z telefonu dodane po ostatnim
   * wystawieniu, zdjęcia AI w następnej scenerii z rotacji i tekst napisany od nowa.
   * Wymusza nowe zdjęcia i nowy tekst.
   */
  relist?: boolean
  sales: Sale[]
  signal?: AbortSignal
  onStep?: (msg: string) => void
  /** Licznik obrazów do kosztorysu (useSettings.bumpImageCount). */
  bumpImageCount?: (n: number) => Promise<void>
}

async function toInline(imageId: ID): Promise<InlineImage | undefined> {
  const rec = await db.images.get(imageId)
  const blob = rec && (await getImageBlob(imageId))
  return rec && blob ? { mime: rec.mime, base64: await blobToBase64(blob) } : undefined
}

async function inlines(ids: ID[]): Promise<InlineImage[]> {
  const out: InlineImage[] = []
  for (const id of ids) {
    const inl = await toInline(id)
    if (inl) out.push(inl)
  }
  return out
}

/** Ile obrazów (płatnych) wygeneruje przygotowanie zdjęć dla przedmiotu. */
export function photosPerItem(item: DraftQueueItem, modelId?: ID): number {
  return item.product.photoIds.length ? 1 + (modelId ? 1 : 0) : 0
}

/** Czy szkic wymaga nowych zdjęć: przedmiot ma oryginał, a nie ma żadnego zdjęcia AI. */
export function needsPhotos(item: DraftQueueItem): boolean {
  return item.product.photoIds.length > 0 && item.product.generatedPhotoIds.length === 0
}

/** Surowa sztuka do zapisu zdjęć: dla modelu dowolna sztuka z designId (zdjęcia są wspólne). */
function rawTarget(item: DraftQueueItem): Product {
  return item.units[0]
}

/** Sceneria zdjęć: pierwszy szkic — produkt na czystym tle w „Studio”; kolejne wystawienie — rotacja. */
interface PhotoLook {
  sceneId: string
  /** Produkt ustawiony w scenerii (inaczej czyste tło studyjne). */
  staged: boolean
  /** Zdjęcia źródłowe przedmiotu (domyślnie pierwsze dwa oryginały). */
  sourceIds?: ID[]
}

const FIRST_LOOK: PhotoLook = { sceneId: FIRST_DRAFT_SCENE, staged: false }

async function generatePhotos(item: DraftQueueItem, opts: DraftRunOptions, look = FIRST_LOOK): Promise<ID[]> {
  const { settings } = opts
  const product = item.product
  const sourceIds = look.sourceIds ?? product.photoIds.slice(0, 2)
  const productInputs = await inlines(sourceIds)
  if (!productInputs.length) return []
  const model = opts.modelId ? await db.models.get(opts.modelId) : undefined
  const imageOpts = {
    apiKey: settings.geminiApiKey,
    model: settings.imageModel,
    resolution: settings.imageResolution ?? DEFAULT_IMAGE_RESOLUTION,
    aspectRatio: DRAFT_ASPECT,
    signal: opts.signal,
    // Płatne: timeout nie jest ponawiany (ryzyko podwójnego naliczenia, patrz callGenerate).
    retryTimeout: false,
  }
  const saved: ID[] = []

  if (model && model.referenceImageIds.length) {
    opts.onStep?.('zdjęcie na modelce')
    const cover = model.coverImageId ?? model.referenceImageIds[0]
    const refIds = [cover, ...model.referenceImageIds.filter((x) => x !== cover)].slice(0, 2)
    const prompt = buildPhotoPrompt({
      mode: 'tryOn',
      product,
      model,
      sceneId: look.sceneId,
      aspectHint: DRAFT_ASPECT_HINT,
      customNotes: TRUE_TO_ITEM_NOTE,
    })
    const { images } = await generateImage(prompt, [...(await inlines(refIds)), ...productInputs], imageOpts)
    await opts.bumpImageCount?.(images.length)
    for (const img of images.slice(0, 1)) {
      const rec = await saveGeneratedToTarget(rawTarget(item), img, {
        modelId: model.id,
        prompt,
        imageModel: settings.imageModel,
        sourceImageIds: [...refIds, ...sourceIds],
      })
      saved.push(rec.id)
    }
  }

  opts.onStep?.('zdjęcie produktu')
  const prompt = buildPhotoPrompt({
    mode: 'enhance',
    product,
    sceneId: look.sceneId,
    staged: look.staged,
    aspectHint: DRAFT_ASPECT_HINT,
    customNotes: TRUE_TO_ITEM_NOTE,
  })
  const { images } = await generateImage(prompt, productInputs, imageOpts)
  await opts.bumpImageCount?.(images.length)
  for (const img of images.slice(0, 1)) {
    const rec = await saveGeneratedToTarget(rawTarget(item), img, {
      prompt,
      imageModel: settings.imageModel,
      sourceImageIds: sourceIds,
    })
    saved.push(rec.id)
  }
  return saved
}

type DraftTarget = Pick<DraftQueueItem, 'kind' | 'key'>

/** Bieżący szkic z bazy (nie z propsów) — batch i karta mogły go właśnie zmienić. */
async function currentDraft(item: DraftTarget): Promise<ListingDraft | undefined> {
  return item.kind === 'design'
    ? (await db.designs.get(item.key))?.listingDraft
    : (await db.products.get(item.key))?.listingDraft
}

/** Zapisuje szkic (całość) na modelu albo produkcie. */
export async function saveDraft(item: DraftTarget, draft: ListingDraft | undefined): Promise<void> {
  if (item.kind === 'design') await patchEntity('designs', item.key, { listingDraft: draft })
  else await patchEntity('products', item.key, { listingDraft: draft })
}

/**
 * Odczyt + zapis szkicu w JEDNEJ transakcji: `next` dostaje świeży szkic, więc dwie szybkie
 * zmiany (blur tytułu i stuknięcie zdjęcia) albo edycja w trakcie generowania się nie gubią.
 */
async function updateDraft(
  item: DraftTarget,
  next: (cur: ListingDraft | undefined) => ListingDraft | undefined | null,
): Promise<void> {
  const table = item.kind === 'design' ? db.designs : db.products
  await db.transaction('rw', table, db.outbox, async () => {
    const draft = next(await currentDraft(item))
    if (draft !== null) await saveDraft(item, draft)
  })
}

/** Zmienia pola szkicu (edycja właściciela w karcie). */
export async function patchDraft(item: DraftTarget, changes: Partial<ListingDraft>): Promise<void> {
  await updateDraft(item, (cur) => (cur ? { ...cur, ...changes, updatedAt: Date.now() } : null))
}

const NO_PHOTO_WARNING =
  'Brak zdjęcia przedmiotu: dodaj zdjęcie w magazynie, żeby wygenerować zdjęcia do ogłoszenia.'
const NO_PRICE_WARNING = 'Brak ceny: wpisz cenę.'

/** Uwagi modelu do tekstu bez naszych własnych (te liczymy od nowa przy każdym zapisie). */
const ownWarningsOut = (w: string[] | undefined) =>
  (w ?? []).filter((x) => x !== NO_PHOTO_WARNING && x !== NO_PRICE_WARNING)

/**
 * Przygotowuje (albo odświeża) szkic przedmiotu: zdjęcia, tekst, cena — i zapisuje go.
 * Rzuca GeminiError/Error; częściowy wynik (np. zapisane już zdjęcia) zostaje w modelu.
 */
export async function prepareDraft(item: DraftQueueItem, opts: DraftRunOptions): Promise<ListingDraft> {
  const { settings } = opts
  if (!settings.geminiApiKey) throw new Error('Dodaj klucz API Gemini w Ustawieniach.')
  const prev = await currentDraft(item)
  const now = Date.now()

  // Zdjęcia: nowe na żądanie; inaczej te ze szkicu, a bez szkicu — istniejące zdjęcia AI modelu.
  // Id usuniętych zdjęć (Studio, edytor) odpadają tu, a nie dopiero przy wyświetlaniu.
  const existing = async (ids: ID[]) =>
    (await db.images.bulkGet(ids)).filter((r): r is NonNullable<typeof r> => !!r).map((r) => r.id)
  let photoIds = await existing(prev?.photoIds ?? item.product.generatedPhotoIds)
  let freshPhotos = false
  // Kolejne wystawienie: plan sprawdzamy przed płatnym generowaniem (bez okładki — nic nie kosztuje).
  const relist = opts.relist ? await relistPlan(item) : undefined
  if (relist) {
    const fresh = await generatePhotos(item, opts, relist.look)
    if (!fresh.length) throw new Error('Nie udało się wygenerować zdjęć AI. Spróbuj ponownie.')
    photoIds = [relist.coverId, ...fresh]
    freshPhotos = true
  } else if (opts.photos) {
    const fresh = await generatePhotos(item, opts)
    if (fresh.length) {
      photoIds = fresh
      freshPhotos = true
    }
  }

  // Bez nowego tekstu zostają też uwagi modelu do niego (nasze własne liczymy od nowa).
  let text: DraftText | undefined = prev && {
    title: prev.title,
    description: prev.description,
    category: prev.category,
    color: prev.color,
    material: prev.material,
    warnings: ownWarningsOut(prev.warnings),
  }
  const newText = opts.text || !!relist
  if (newText || !text) {
    opts.onStep?.('tytuł i opis')
    // Tekst czyta ORYGINAŁ (prawdziwy przedmiot), a gdy go brak — pierwsze zdjęcie AI.
    const srcIds = item.product.photoIds.length ? item.product.photoIds.slice(0, 2) : photoIds.slice(0, 1)
    const images = await inlines(srcIds)
    // Kolejne wystawienie pisze od nowa względem tekstu poprzedniego ogłoszenia.
    const previous = relist && prev ? { title: prev.title, description: prev.description } : undefined
    const raw = await extractFromImages(buildDraftPrompt(item, images.length > 0, previous), images, {
      apiKey: settings.geminiApiKey,
      model: settings.textModel || DEFAULT_TEXT_MODEL,
      responseSchema: DRAFT_RESPONSE_SCHEMA,
      temperature: relist ? 1 : 0.8,
      signal: opts.signal,
    })
    text = parseDraftResponse(raw)
  }
  // Cena wpisana ręcznie zostaje; inaczej liczymy od nowa (sprzedaże mogły dojść).
  const price =
    prev?.priceBasis === 'manual'
      ? { price: prev.price, minPrice: prev.minPrice, priceBasis: prev.priceBasis }
      : (() => {
          const s = suggestDraftPrice(item.members, opts.sales)
          return s ? { price: s.price, minPrice: s.minPrice, priceBasis: s.basis } : {}
        })()
  const draft: ListingDraft = {
    title: text.title,
    description: text.description,
    category: text.category,
    color: text.color,
    material: text.material,
    ...price,
    photoIds,
    source: newText || !prev ? 'gemini' : prev.source,
    edited: newText || !prev ? undefined : prev.edited,
    // Zwykłe nowe zdjęcia (Studio, bez okładki z telefonu) to już nie zestaw na kolejne wystawienie.
    relistSetAt: relist ? undefined : freshPhotos ? undefined : prev?.relistSetAt,
    sceneId: relist ? relist.look.sceneId : freshPhotos ? undefined : prev?.sceneId,
    createdAt: prev?.createdAt ?? now,
    updatedAt: now,
  }
  // Generowanie trwa do minuty. Co w tym czasie zmienił właściciel albo Lister (zapis przez
  // sync), wygrywa z tym przebiegiem we wszystkim, czego ten przebieg nie wygenerował od nowa;
  // tekst napisany przez kogoś innego wygrywa zawsze, a szkic usunięty w tym czasie zostaje usunięty.
  let saved: ListingDraft | undefined
  await updateDraft(item, (latest) => {
    if (prev && !latest) return null
    let next = draft
    let modelWarnings = text.warnings
    if (latest && latest.updatedAt !== prev?.updatedAt) {
      // Zestaw na kolejne wystawienie zawsze ma nowy tekst: stary to ten z poprzedniego ogłoszenia.
      const keepText = !relist && (!opts.text || latest.source !== 'gemini' || !!latest.edited)
      if (keepText) modelWarnings = ownWarningsOut(latest.warnings)
      next = {
        ...draft,
        ...(keepText
          ? {
              title: latest.title,
              description: latest.description,
              category: latest.category,
              color: latest.color,
              material: latest.material,
              source: latest.source,
              edited: latest.edited,
            }
          : {}),
        ...(freshPhotos ? {} : { photoIds: latest.photoIds }),
        ...(latest.priceBasis === 'manual'
          ? { price: latest.price, minPrice: latest.minPrice, priceBasis: latest.priceBasis }
          : {}),
      }
    }
    // Uwagi liczone na końcu, ze stanu, który faktycznie się zapisze.
    const warnings = [
      ...(!item.product.photoIds.length && !next.photoIds.length ? [NO_PHOTO_WARNING] : []),
      ...modelWarnings,
      ...(next.price == null ? [NO_PRICE_WARNING] : []),
    ]
    saved = {
      ...next,
      // Stempel przy zapisie: wystawienie odnotowane w trakcie generowania dotyczyło starego zestawu.
      ...(relist ? { relistSetAt: Date.now() } : {}),
      warnings: warnings.length ? warnings : undefined,
    }
    return saved
  })
  if (!saved) throw new Error('Szkic został usunięty w trakcie generowania.')
  if (relist) await recordScene(item, relist.look.sceneId)
  return saved
}

/** Model albo samodzielny produkt, do którego należą zdjęcia i historia scenerii. */
async function ownerOf(item: DraftTarget) {
  return item.kind === 'design' ? db.designs.get(item.key) : db.products.get(item.key)
}

export interface RelistPlan {
  coverId: ID
  look: PhotoLook
}

/**
 * Plan nowego zestawu z bazy: okładka (zdjęcie z telefonu dodane po ostatnim wystawieniu)
 * i sceneria zdjęć AI (najdawniej użyta). Źródłem zdjęć AI są pozostałe oryginały (zwykle
 * czyste zdjęcia produktu), a gdy ich brak — samo zdjęcie z telefonu.
 */
export async function relistPlan(item: DraftQueueItem): Promise<RelistPlan> {
  const owner = await ownerOf(item)
  const originals = (await db.images.bulkGet(owner?.photoIds ?? [])).filter(
    (r): r is NonNullable<typeof r> => !!r,
  )
  const coverId = relistCoverId(originals, lastListedAt(item))
  if (!coverId) throw new Error('Dodaj zdjęcie z telefonu: będzie okładką nowego ogłoszenia.')
  const others = originals.map((r) => r.id).filter((id) => id !== coverId)
  return {
    coverId,
    look: {
      sceneId: nextRelistScene(owner?.listingSceneIds).id,
      staged: true,
      sourceIds: (others.length ? others : [coverId]).slice(0, 2),
    },
  }
}

/** Dopisuje scenerię do historii modelu/produktu (rotacja przy następnym wystawieniu). */
async function recordScene(item: DraftTarget, sceneId: string): Promise<void> {
  const table = item.kind === 'design' ? db.designs : db.products
  await db.transaction('rw', table, db.outbox, async () => {
    const owner = await ownerOf(item)
    if (!owner) return
    const listingSceneIds = withRelistScene(owner.listingSceneIds, sceneId)
    if (item.kind === 'design') await patchEntity('designs', item.key, { listingSceneIds })
    else await patchEntity('products', item.key, { listingSceneIds })
  })
}

/** Zapisuje zdjęcie z telefonu jako oryginał przedmiotu (okładka kolejnego wystawienia). */
export async function addPhonePhoto(item: DraftTarget, file: Blob): Promise<ID> {
  const rec = await addImageFromFile(
    file,
    'product',
    item.kind === 'design' ? { designId: item.key } : { productId: item.key },
    { preserveResolution: true },
  )
  if (!isCoverSize(rec)) {
    await deleteEntity('images', rec.id)
    throw new Error(
      `Zdjęcie ma za małą rozdzielczość (${Math.max(rec.width, rec.height)} px, potrzeba co najmniej ${RELIST_COVER_MIN_PX} px). Zrób je aparatem telefonu.`,
    )
  }
  const table = item.kind === 'design' ? db.designs : db.products
  await db.transaction('rw', table, db.outbox, async () => {
    const owner = await ownerOf(item)
    if (!owner) return
    const photoIds = [...owner.photoIds, rec.id]
    if (item.kind === 'design') await patchEntity('designs', item.key, { photoIds })
    else await patchEntity('products', item.key, { photoIds })
  })
  return rec.id
}

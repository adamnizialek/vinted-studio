// Przygotowanie szkicu ogłoszenia w aplikacji (Gemini): tekst ze zdjęcia + faktów, zdjęcia
// (czyste zdjęcie produktu i opcjonalnie na modelce AI), cena z historii. Kolejne wystawienie
// tej samej rzeczy dostaje cały nowy zestaw z AI ze zdjęć produktu (bez nowych zdjęć od
// właściciela). Zapis w Design/Product.listingDraft — synchronizuje się jak reszta modelu.
// Wystawia właściciel ręcznie.

import { db, patchEntity } from '@/db/db'
import type { AiModel, AppSettings, ID, ListingDraft, Product, Sale } from '@/db/types'
import { DEFAULT_IMAGE_RESOLUTION, DEFAULT_TEXT_MODEL } from './constants'
import { extractFromImages, GeminiError, generateImage, type InlineImage } from './gemini'
import { blobToBase64, getImageBlob } from './images'
import { saveGeneratedToTarget } from './generatedPhotos'
import {
  buildPhotoPrompt,
  FIRST_DRAFT_SCENE,
  RELIST_SET_SIZE,
  relistModelId,
  relistShots,
  withRelistScene,
} from './prompts'
import {
  buildDraftPrompt,
  DRAFT_RESPONSE_SCHEMA,
  parseDraftResponse,
  relistState,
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
   * Nowy zestaw na kolejne wystawienie: RELIST_SET_SIZE zdjęć AI ze zdjęć produktu
   * (na modelce i produktu, każde w innej scenerii, najdawniej użytej) zamiast zdjęć
   * szkicu. Tekst pisze od nowa, dopóki szkic ma tekst poprzedniego ogłoszenia.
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

/** Ile obrazów (płatnych) ma nowy zestaw na kolejne wystawienie (0 = brak zdjęć produktu). */
export function relistPhotoCount(item: DraftQueueItem): number {
  return item.product.photoIds.length ? RELIST_SET_SIZE : 0
}

/** Czy szkic wymaga nowych zdjęć: przedmiot ma oryginał, a nie ma żadnego zdjęcia AI. */
export function needsPhotos(item: DraftQueueItem): boolean {
  return item.product.photoIds.length > 0 && item.product.generatedPhotoIds.length === 0
}

/** Surowa sztuka do zapisu zdjęć: dla modelu dowolna sztuka z designId (zdjęcia są wspólne). */
function rawTarget(item: DraftQueueItem): Product {
  return item.units[0]
}

/** Jedno zdjęcie AI do wygenerowania. */
interface Shot {
  sceneId: string
  /** Na modelce (try-on); inaczej sam produkt. */
  onModel: boolean
  /** Produkt ustawiony w scenerii (inaczej czyste tło studyjne). */
  staged: boolean
}

/** Co wygenerować: zdjęcia po kolei, modelka do zdjęć na modelce i zdjęcia źródłowe przedmiotu. */
interface PhotoPlan {
  shots: Shot[]
  modelId?: ID
  /** Zdjęcia źródłowe przedmiotu (domyślnie pierwsze dwa oryginały). */
  sourceIds?: ID[]
}

/** Pierwszy szkic: na modelce (gdy wybrana) i produkt na czystym tle, oba w „Studio”. */
function firstPlan(modelId?: ID): PhotoPlan {
  const shots: Shot[] = [{ sceneId: FIRST_DRAFT_SCENE, onModel: false, staged: false }]
  if (modelId) shots.unshift({ sceneId: FIRST_DRAFT_SCENE, onModel: true, staged: false })
  return { shots, modelId }
}

/** Błąd, po którym nie ma sensu generować dalej (brak płatności, zły klucz) — przerywa całość. */
export function isFatalGeminiError(e: unknown): boolean {
  return e instanceof GeminiError && (e.code === 'billing' || e.status === 400 || e.status === 403)
}

interface GeneratedSet {
  ids: ID[]
  /** Ile zdjęć z planu nie powstało (pozostałe zostają). */
  failed: number
  /** Czy powstało choć jedno zdjęcie na modelce. */
  onModel: boolean
  /** Sceneria pierwszego zdjęcia, które powstało (okładka). */
  coverSceneId?: string
  /** Przerwanie albo brak płatności po części zdjęć: zapisz je, potem rzuć ten błąd. */
  stopped?: unknown
}

/**
 * Generuje zdjęcia z planu po kolei. Pojedyncze nieudane zdjęcie nie przekreśla
 * zapłaconych już pozostałych. Przerwanie albo brak płatności kończy od razu: bez
 * żadnego zdjęcia rzuca, a po części zwraca je ze `stopped` (zapłacone nie przepadają).
 */
async function generatePhotos(item: DraftQueueItem, opts: DraftRunOptions, plan: PhotoPlan): Promise<GeneratedSet> {
  const { settings } = opts
  const product = item.product
  const sourceIds = plan.sourceIds ?? product.photoIds.slice(0, 2)
  const productInputs = await inlines(sourceIds)
  if (!productInputs.length) return { ids: [], failed: 0, onModel: false }
  const model = plan.modelId ? await db.models.get(plan.modelId) : undefined
  const refIds = model?.referenceImageIds.length
    ? (() => {
        const cover = model.coverImageId ?? model.referenceImageIds[0]
        return [cover, ...model.referenceImageIds.filter((x) => x !== cover)].slice(0, 2)
      })()
    : []
  const modelInputs = refIds.length ? await inlines(refIds) : []
  const imageOpts = {
    apiKey: settings.geminiApiKey,
    model: settings.imageModel,
    resolution: settings.imageResolution ?? DEFAULT_IMAGE_RESOLUTION,
    aspectRatio: DRAFT_ASPECT,
    signal: opts.signal,
    // Płatne: timeout nie jest ponawiany (ryzyko podwójnego naliczenia, patrz callGenerate).
    retryTimeout: false,
  }
  // Zdjęcia na modelce bez użytecznej modelki odpadają (modelkę mogła usunąć inna karta).
  const shots = plan.shots.filter((s) => !s.onModel || (model && modelInputs.length))
  const many = shots.length > 2
  const saved: ID[] = []
  let onModel = false
  let coverSceneId: string | undefined
  let lastError: unknown
  let stopped: unknown
  // Nieudane = wszystko z planu, co nie powstało (też zdjęcia na modelce, które odpadły).
  const result = () => ({ ids: saved, failed: plan.shots.length - saved.length, onModel, coverSceneId, stopped })

  for (const [i, shot] of shots.entries()) {
    const n = many ? ` ${i + 1}/${shots.length}` : ''
    opts.onStep?.(shot.onModel ? `zdjęcie na modelce${n}` : `zdjęcie produktu${n}`)
    const prompt =
      shot.onModel && model
        ? buildPhotoPrompt({
            mode: 'tryOn',
            product,
            model,
            sceneId: shot.sceneId,
            aspectHint: DRAFT_ASPECT_HINT,
            customNotes: TRUE_TO_ITEM_NOTE,
          })
        : buildPhotoPrompt({
            mode: 'enhance',
            product,
            sceneId: shot.sceneId,
            staged: shot.staged,
            aspectHint: DRAFT_ASPECT_HINT,
            customNotes: TRUE_TO_ITEM_NOTE,
          })
    const inputs = shot.onModel ? [...modelInputs, ...productInputs] : productInputs
    try {
      const { images } = await generateImage(prompt, inputs, imageOpts)
      await opts.bumpImageCount?.(images.length)
      const img = images[0]
      if (!img) continue
      const rec = await saveGeneratedToTarget(rawTarget(item), img, {
        ...(shot.onModel && model ? { modelId: model.id } : {}),
        prompt,
        imageModel: settings.imageModel,
        sourceImageIds: shot.onModel ? [...refIds, ...sourceIds] : sourceIds,
      })
      saved.push(rec.id)
      coverSceneId ??= shot.sceneId
      if (shot.onModel) onModel = true
    } catch (e) {
      if (opts.signal?.aborted || isFatalGeminiError(e)) {
        if (!saved.length) throw e
        stopped = e
        break
      }
      lastError = e
    }
  }
  if (!saved.length && lastError) throw lastError
  return result()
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

const PARTIAL_SET_WARNING = 'Nie wyszło'
const partialSetWarning = (failed: number, total: number) =>
  `${PARTIAL_SET_WARNING} ${failed} z ${total} zdjęć AI: wystaw z tymi albo stuknij „Nowe zdjęcia”.`

/** Uwagi modelu do tekstu bez naszych własnych (te liczymy od nowa przy każdym zapisie). */
const ownWarningsOut = (w: string[] | undefined) =>
  (w ?? []).filter(
    (x) => x !== NO_PHOTO_WARNING && x !== NO_PRICE_WARNING && !x.startsWith(`${PARTIAL_SET_WARNING} `),
  )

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
  // Kolejne wystawienie: plan sprawdzamy przed płatnym generowaniem (bez zdjęć produktu nic nie kosztuje).
  const relist = opts.relist ? await relistPlan(item, opts.modelId) : undefined
  // Tekst poprzedniego ogłoszenia piszemy od nowa; tekst świeżego zestawu zostaje (chyba że `text`).
  const rewrite = !!relist && relistState({ ...item, draft: prev }) !== 'ready'

  // Bez nowego tekstu zostają też uwagi modelu do niego (nasze własne liczymy od nowa).
  let text: DraftText | undefined = prev && {
    title: prev.title,
    description: prev.description,
    category: prev.category,
    color: prev.color,
    material: prev.material,
    warnings: ownWarningsOut(prev.warnings),
  }
  const newText = opts.text || rewrite
  if (newText || !text) {
    opts.onStep?.('tytuł i opis')
    // Tekst czyta ORYGINAŁ (prawdziwy przedmiot), a gdy go brak — pierwsze zdjęcie AI.
    const srcIds = item.product.photoIds.length ? item.product.photoIds.slice(0, 2) : photoIds.slice(0, 1)
    const images = await inlines(srcIds)
    // Kolejne wystawienie pisze od nowa względem tekstu poprzedniego ogłoszenia.
    const previous = rewrite && prev ? { title: prev.title, description: prev.description } : undefined
    const raw = await extractFromImages(buildDraftPrompt(item, images.length > 0, previous), images, {
      apiKey: settings.geminiApiKey,
      model: settings.textModel || DEFAULT_TEXT_MODEL,
      responseSchema: DRAFT_RESPONSE_SCHEMA,
      temperature: relist ? 1 : 0.8,
      signal: opts.signal,
    })
    text = parseDraftResponse(raw)
  }

  // Zdjęcia po tekście: tani tekst, który się nie uda, nie zostawia zapłaconych zdjęć poza
  // szkicem. Przerwanie po części zdjęć zapisuje tę część i dopiero potem rzuca.
  let freshPhotos = false
  let partialWarning: string | undefined
  let usedModel = false
  let coverSceneId: string | undefined
  let stopped: unknown
  if (relist || opts.photos) {
    const plan = relist ?? firstPlan(opts.modelId)
    const fresh = await generatePhotos(item, opts, plan)
    if (relist && !fresh.ids.length) throw new Error('Nie udało się wygenerować zdjęć AI. Spróbuj ponownie.')
    if (fresh.ids.length) {
      photoIds = fresh.ids
      freshPhotos = true
      if (fresh.failed) partialWarning = partialSetWarning(fresh.failed, plan.shots.length)
    }
    usedModel = fresh.onModel
    coverSceneId = fresh.coverSceneId
    stopped = fresh.stopped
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
    // Zwykłe nowe zdjęcia (te same „Studio” co pierwszy szkic) to już nie zestaw na kolejne wystawienie.
    relistSetAt: relist ? undefined : freshPhotos ? undefined : prev?.relistSetAt,
    sceneId: relist ? coverSceneId : freshPhotos ? undefined : prev?.sceneId,
    modelId: relist ? (usedModel ? relist.modelId : undefined) : freshPhotos ? undefined : prev?.modelId,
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
      const keepText = !rewrite && (!opts.text || latest.source !== 'gemini' || !!latest.edited)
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
      ...(partialWarning ? [partialWarning] : []),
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
  if (relist && coverSceneId) await recordRelist(item, relist, usedModel, coverSceneId)
  if (stopped) throw stopped
  return saved
}

/** Model albo samodzielny produkt, do którego należą zdjęcia i historia scenerii. */
async function ownerOf(item: DraftTarget) {
  return item.kind === 'design' ? db.designs.get(item.key) : db.products.get(item.key)
}

export interface RelistPlan extends PhotoPlan {
  sourceIds: ID[]
}

/** Modelki, na których da się zrobić zdjęcie (mają zdjęcie referencyjne). */
export const usableModels = (models: AiModel[]) => models.filter((m) => m.referenceImageIds.length > 0)

/**
 * Plan nowego zestawu z bazy, cały ze zdjęć produktu (z AliExpress), bez zdjęć od
 * właściciela: modelka (wybrana albo najdawniej użyta przy tej rzeczy) i RELIST_SET_SIZE
 * zdjęć, każde w innej scenerii, najdawniej użytej. Bez zdjęć produktu rzuca, zanim cokolwiek kosztuje.
 */
export async function relistPlan(item: DraftQueueItem, chosenModelId?: ID): Promise<RelistPlan> {
  const owner = await ownerOf(item)
  const originals = (await db.images.bulkGet(owner?.photoIds ?? [])).filter(
    (r): r is NonNullable<typeof r> => !!r,
  )
  if (!originals.length)
    throw new Error('Brak zdjęć produktu: dodaj w magazynie zdjęcia z AliExpress, z nich powstanie nowy zestaw.')
  // Ta sama kolejność co lista na ekranie (od najstarszej), więc remis wybiera modelkę, którą panel pokazał.
  const models = usableModels(await db.models.orderBy('createdAt').toArray())
  const modelId = relistModelId(models, owner?.listingModelIds, chosenModelId)
  return {
    modelId,
    sourceIds: originals.slice(0, 2).map((r) => r.id),
    shots: relistShots(owner?.listingSceneIds, !!modelId).map((s) => ({ ...s, staged: true })),
  }
}

/** Dopisuje scenerie i modelkę zestawu do historii modelu/produktu (rotacja przy następnym wystawieniu). */
async function recordRelist(item: DraftTarget, plan: RelistPlan, usedModel: boolean, coverSceneId: string): Promise<void> {
  const table = item.kind === 'design' ? db.designs : db.products
  await db.transaction('rw', table, db.outbox, async () => {
    const owner = await ownerOf(item)
    if (!owner) return
    const listingSceneIds = withRelistScene(owner.listingSceneIds, coverSceneId)
    const listingModelIds =
      plan.modelId && usedModel
      ? [...(owner.listingModelIds ?? []), plan.modelId].slice(-20)
      : owner.listingModelIds
    if (item.kind === 'design') await patchEntity('designs', item.key, { listingSceneIds, listingModelIds })
    else await patchEntity('products', item.key, { listingSceneIds, listingModelIds })
  })
}

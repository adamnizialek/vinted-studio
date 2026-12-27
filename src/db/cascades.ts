import { type SyncTable } from '@/sync/core'
import { db } from './schema'
import { type EntityMap, stageDelete, stageWrite } from './writes'

// ---------------------------------------------------------------------------
// Kaskadowe usuwanie (soft — propaguje się przez tombstone'y w outboxie)
// z możliwością cofnięcia („Cofnij”)
// ---------------------------------------------------------------------------

/**
 * Jak długo tombstone'y usunięcia przez użytkownika czekają na tym urządzeniu, zanim
 * synchronizacja je wypchnie (okno „Cofnij” + zapas). Tombstone obrazu kasuje jego
 * blob w R2, więc bez tego wstrzymania cofnięcie po synchronizacji (~4 s) nie miałoby
 * z czego odtworzyć zdjęć, których pełny plik nie leży lokalnie.
 */
export const DELETE_HOLD_MS = 30_000

/** Wiersz usunięty przez użytkownika, dokładnie taki, jaki był przed usunięciem. */
type DeletedRow = { [K in SyncTable]: { table: K; rec: EntityMap[K] } }[SyncTable]

/** Wszystko, co zabrało jedno usunięcie — wystarcza, by je w całości cofnąć. */
export interface DeletedRows {
  /** W kolejności przywracania (model przed swoimi rozmiarami). */
  rows: DeletedRow[]
  /** Obrazy, których pełny plik czekał na wysłanie do R2 (lokalna kolejka blob_outbox). */
  blobUploads: string[]
}

const cascadeTables = () => [db.products, db.designs, db.images, db.outbox, db.blob_outbox]

/** Usuwa wiersz lokalnie i kolejkuje WSTRZYMANY tombstone (patrz DELETE_HOLD_MS). */
function deleteHeld(table: SyncTable, id: string, now: number): Promise<void> {
  return stageDelete(table, id, now, now + DELETE_HOLD_MS)
}

/** Zapamiętuje i usuwa obrazy (wraz z ich miejscem w kolejce wysyłki do R2). */
async function takeImages(ids: string[], out: DeletedRows, now: number): Promise<void> {
  for (const imgId of ids) {
    const img = await db.images.get(imgId)
    if (img) out.rows.push({ table: 'images', rec: img })
    if (await db.blob_outbox.get(imgId)) out.blobUploads.push(imgId)
    await deleteHeld('images', imgId, now)
    await db.blob_outbox.delete(imgId)
  }
}

/**
 * Usuwa JEDEN produkt. Rozmiar modelu (designId) znika sam — model, jego zdjęcia,
 * opisy, ogłoszenia i szkic zostają ZAWSZE, także gdy to był ostatni rozmiar (model
 * bez rozmiarów czeka w Magazynie na nowy rozmiar). Cały model usuwa wyłącznie
 * deleteDesignCascade. Samodzielny produkt idzie razem ze swoimi zdjęciami.
 * Nie usuwa wpisów sprzedaży — tam zostaje zdenormalizowana nazwa produktu.
 * Zwraca, co usunięto (dla „Cofnij”: restoreDeleted), albo undefined, gdy nie było czego.
 */
export async function deleteProductCascade(productId: string): Promise<DeletedRows | undefined> {
  const now = Date.now()
  return db.transaction('rw', cascadeTables(), async () => {
    const product = await db.products.get(productId)
    if (!product) return undefined
    const out: DeletedRows = { rows: [{ table: 'products', rec: product }], blobUploads: [] }
    // Rozmiar modelu nie ma własnych obrazów (są wspólne na modelu) — idzie tylko on.
    if (!product.designId) {
      await takeImages([...product.photoIds, ...product.generatedPhotoIds], out, now)
    }
    await deleteHeld('products', productId, now)
    return out
  })
}

/** Usuwa modelkę wraz z jej zdjęciami referencyjnymi. */
export async function deleteModelCascade(modelId: string): Promise<void> {
  const model = await db.models.get(modelId)
  if (!model) return
  const now = Date.now()
  await db.transaction('rw', db.models, db.images, db.outbox, async () => {
    for (const imgId of model.referenceImageIds) await stageDelete('images', imgId, now)
    await stageDelete('models', modelId, now)
  })
}

/**
 * Kaskadowe usunięcie CAŁEGO modelu: model + współdzielone obrazy + WSZYSCY członkowie.
 * Zwraca, co usunięto (dla „Cofnij”: restoreDeleted), albo undefined, gdy nie było modelu.
 */
export async function deleteDesignCascade(designId: string): Promise<DeletedRows | undefined> {
  const now = Date.now()
  return db.transaction('rw', cascadeTables(), async () => {
    const design = await db.designs.get(designId)
    if (!design) return undefined
    const out: DeletedRows = { rows: [{ table: 'designs', rec: design }], blobUploads: [] }
    await takeImages([...design.photoIds, ...design.generatedPhotoIds], out, now)
    const members = await db.products.where('designId').equals(designId).toArray()
    for (const m of members) {
      out.rows.push({ table: 'products', rec: m })
      await deleteHeld('products', m.id, now)
    }
    await deleteHeld('designs', designId, now)
    return out
  })
}

/** Przywraca wiersz z nowym `updatedAt` i kolejkuje jego upsert (zastępuje tombstone). */
function restoreRow<K extends SyncTable>(
  r: { table: K; rec: EntityMap[K] },
  now: number,
): Promise<void> {
  return stageWrite(r.table, { ...r.rec, updatedAt: now })
}

/**
 * Cofa usunięcie: przywraca każdy wiersz dokładnie takim, jaki był (obrazy z plikami),
 * z nowym `updatedAt`, i kolejkuje upserty — zastępują one wstrzymane tombstone'y,
 * więc chmura i inne urządzenia nigdy nie zobaczą usunięcia (albo zobaczą powrót).
 * Zwraca false i niczego nie zmienia, gdy rozmiaru nie ma gdzie przywrócić, bo jego
 * model został w międzyczasie usunięty.
 */
export async function restoreDeleted(deleted: DeletedRows): Promise<boolean> {
  const now = Date.now()
  return db.transaction('rw', cascadeTables(), async () => {
    const restoringDesigns = new Set(
      deleted.rows.filter((r) => r.table === 'designs').map((r) => r.rec.id),
    )
    for (const r of deleted.rows) {
      if (r.table !== 'products' || !r.rec.designId || restoringDesigns.has(r.rec.designId)) continue
      if (!(await db.designs.get(r.rec.designId))) return false
    }
    const uploads = new Set(deleted.blobUploads)
    for (const r of deleted.rows) {
      const queued = await db.outbox.get([r.table, r.rec.id])
      // Wstrzymany tombstone wciąż tu jest = chmura (i plik w R2) nietknięta. Jeśli już
      // wyszedł, R2 skasował plik obrazu — trzeba go wysłać ponownie z lokalnej kopii.
      const reachedCloud = !(queued?.deleted === 1 && queued.holdUntil != null)
      await restoreRow(r, now)
      if (r.table === 'images' && r.rec.blob && reachedCloud) uploads.add(r.rec.id)
    }
    for (const id of uploads) {
      if ((await db.images.get(id))?.blob) await db.blob_outbox.put({ id })
    }
    return true
  })
}

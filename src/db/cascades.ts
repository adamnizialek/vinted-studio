import { db } from './schema'
import { deleteEntity, stageDelete } from './writes'

// ---------------------------------------------------------------------------
// Kaskadowe usuwanie (soft — propaguje się przez tombstone'y w outboxie)
// ---------------------------------------------------------------------------

/**
 * Usuwa produkt wraz z powiązanymi obrazami (kaskada).
 * Nie usuwa wpisów sprzedaży — tam zostaje zdenormalizowana nazwa produktu.
 */
export async function deleteProductCascade(productId: string): Promise<void> {
  const product = await db.products.get(productId)
  if (!product) return
  // Rozmiar należący do modelu: nie ma własnych obrazów (są wspólne na modelu).
  if (product.designId) {
    const designId = product.designId
    await db.transaction(
      'rw',
      [db.products, db.designs, db.images, db.outbox, db.blob_outbox],
      async () => {
        const siblings = await db.products.where('designId').equals(designId).count()
        if (siblings <= 1) {
          await deleteDesignCascade(designId) // ostatni rozmiar -> usuń model (nested, reuses tx)
        } else {
          await deleteEntity('products', productId) // nested, reuses tx
        }
      },
    )
    return
  }
  // Samodzielny produkt: usuwa też własne obrazy (zdjęcia + wygenerowane), z tombstone'ami.
  const imageIds = [...product.photoIds, ...product.generatedPhotoIds]
  const now = Date.now()
  await db.transaction('rw', db.products, db.images, db.outbox, async () => {
    for (const imgId of imageIds) await stageDelete('images', imgId, now)
    await stageDelete('products', productId, now)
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

/** Kaskadowe usunięcie modelu: model + współdzielone obrazy + WSZYSCY członkowie. */
export async function deleteDesignCascade(designId: string): Promise<void> {
  const now = Date.now()
  await db.transaction(
    'rw', [db.products, db.designs, db.images, db.outbox, db.blob_outbox],
    async () => {
      const design = await db.designs.get(designId)
      if (!design) return
      for (const imgId of [...design.photoIds, ...design.generatedPhotoIds]) {
        await stageDelete('images', imgId, now)
        await db.blob_outbox.delete(imgId)
      }
      const members = await db.products.where('designId').equals(designId).toArray()
      for (const m of members) await stageDelete('products', m.id, now)
      await stageDelete('designs', designId, now)
    },
  )
}

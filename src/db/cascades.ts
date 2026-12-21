import { db } from './schema'
import { deleteEntity } from './writes'

// ---------------------------------------------------------------------------
// Kaskadowe usuwanie (soft — propaguje sie przez tombstone'y w outboxie)
// ---------------------------------------------------------------------------

/**
 * Usuwa produkt wraz z powiazanymi obrazami (kaskada).
 * Nie usuwa wpisow sprzedazy — tam zostaje zdenormalizowana nazwa produktu.
 */
export async function deleteProductCascade(productId: string): Promise<void> {
  const product = await db.products.get(productId)
  if (!product) return
  // Rozmiar nalezacy do modelu: nie ma wlasnych obrazow (sa wspolne na modelu).
  if (product.designId) {
    const designId = product.designId
    await db.transaction(
      'rw',
      [db.products, db.designs, db.images, db.outbox, db.blob_outbox],
      async () => {
        const siblings = await db.products.where('designId').equals(designId).count()
        if (siblings <= 1) {
          await deleteDesignCascade(designId) // ostatni rozmiar -> usun model (nested, reuses tx)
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
    for (const imgId of imageIds) {
      await db.images.delete(imgId)
      await db.outbox.put({ table: 'images', id: imgId, deleted: 1, updatedAt: now })
    }
    await db.products.delete(productId)
    await db.outbox.put({ table: 'products', id: productId, deleted: 1, updatedAt: now })
  })
}

/** Usuwa modelke wraz z jej zdjeciami referencyjnymi. */
export async function deleteModelCascade(modelId: string): Promise<void> {
  const model = await db.models.get(modelId)
  if (!model) return
  const now = Date.now()
  await db.transaction('rw', db.models, db.images, db.outbox, async () => {
    for (const imgId of model.referenceImageIds) {
      await db.images.delete(imgId)
      await db.outbox.put({ table: 'images', id: imgId, deleted: 1, updatedAt: now })
    }
    await db.models.delete(modelId)
    await db.outbox.put({ table: 'models', id: modelId, deleted: 1, updatedAt: now })
  })
}

/** Kaskadowe usuniecie modelu: model + wspoldzielone obrazy + WSZYSCY czlonkowie. */
export async function deleteDesignCascade(designId: string): Promise<void> {
  const now = Date.now()
  await db.transaction(
    'rw', [db.products, db.designs, db.images, db.outbox, db.blob_outbox],
    async () => {
      const design = await db.designs.get(designId)
      if (!design) return
      for (const imgId of [...design.photoIds, ...design.generatedPhotoIds]) {
        await db.images.delete(imgId)
        await db.outbox.put({ table: 'images', id: imgId, deleted: 1, updatedAt: now })
        await db.blob_outbox.delete(imgId)
      }
      const members = await db.products.where('designId').equals(designId).toArray()
      for (const m of members) {
        await db.products.delete(m.id)
        await db.outbox.put({ table: 'products', id: m.id, deleted: 1, updatedAt: now })
      }
      await db.designs.delete(designId)
      await db.outbox.put({ table: 'designs', id: designId, deleted: 1, updatedAt: now })
    },
  )
}

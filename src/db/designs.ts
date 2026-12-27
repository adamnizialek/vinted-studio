import type { Design, ImageRecord, Product } from './types'
import { DEFAULT_CONDITION } from '@/lib/constants'
import { uid } from '@/lib/id'
import {
  listingsFor,
  listingsFromProducts,
  memberListingPatch,
  mergeListings,
} from '@/lib/listing'
import { db } from './schema'
import { stageDelete, stageWrite } from './writes'
import { asDesignMember, mergeDescriptions } from './designMember'

/**
 * Łączy >=2 SAMODZIELNE produkty w nowy model. `primaryId` zasiewa tożsamość;
 * zdjęcia/opisy/tagi WSZYSTKICH członków są scalane do modelu (dedup po id,
 * kolejność: primary pierwszy), co najwyżej jeden opis `active`. Każdy członek:
 * designId = model.id, pola wspólne wyczyszczone; obrazy dostają designId.
 */
export async function groupProducts(
  productIds: string[],
  primaryId: string,
): Promise<Design> {
  const uniqueIds = [...new Set(productIds)]
  if (uniqueIds.length < 2) throw new Error('Zaznacz co najmniej dwa produkty.')
  if (!uniqueIds.includes(primaryId)) throw new Error('Produkt główny musi być zaznaczony.')
  const now = Date.now()
  const designId = uid()
  return db.transaction('rw', db.products, db.designs, db.images, db.outbox, async () => {
    const loaded = await Promise.all(uniqueIds.map((id) => db.products.get(id)))
    const products = loaded.filter((p): p is Product => !!p && !p.designId)
    if (products.length < 2)
      throw new Error('Potrzebne co najmniej dwa samodzielne produkty (pozostałe są już w modelu).')
    const primary = products.find((p) => p.id === primaryId)
    if (!primary) throw new Error('Nie znaleziono produktu głównego (lub jest już w modelu).')
    const ordered = [primary, ...products.filter((p) => p.id !== primaryId)]

    const dedup = (xs: string[]) => [...new Set(xs)]
    const photoIds = dedup(ordered.flatMap((p) => p.photoIds))
    const generatedPhotoIds = dedup(ordered.flatMap((p) => p.generatedPhotoIds))
    const tags = dedup(ordered.flatMap((p) => p.tags))

    const primaryActiveId = primary.descriptions.find((d) => d.active)?.id
    const descriptions = mergeDescriptions(
      ordered.flatMap((p) => p.descriptions),
      primaryActiveId,
    )

    const design: Design = {
      id: designId,
      name: primary.name,
      brand: primary.brand,
      color: primary.color,
      material: primary.material,
      category: primary.category,
      tags,
      photoIds,
      generatedPhotoIds,
      descriptions,
      createdAt: now,
      updatedAt: now,
    }
    // Wystawione przedmioty wnoszą swoje ogłoszenia do modelu (z prawdziwymi datami).
    const listings = listingsFromProducts(products)
    if (listings.length) design.listings = listings
    await stageWrite('designs', design)

    for (const img of await db.images.bulkGet([...photoIds, ...generatedPhotoIds])) {
      if (!img) continue
      await stageWrite('images', { ...img, designId, productId: undefined, updatedAt: now })
    }

    for (const p of ordered) {
      const next = asDesignMember(p, designId, now)
      // Sztuka idzie za swoimi ogłoszeniami; bez nich model nie zdejmuje jej z Vinted.
      if (listingsFor(design.listings, next).length)
        Object.assign(next, memberListingPatch(next, design.listings))
      await stageWrite('products', next)
    }
    return design
  })
}

/**
 * Dodaje istniejące, SAMODZIELNE produkty do JUŻ istniejącego modelu. Odpowiednik
 * `groupProducts`, ale celem jest gotowy Design — nie tworzy nowego. Zdjęcia/opisy/
 * tagi dołączanych produktów są scalane do modelu (dedup po id; treść modelu jest
 * pierwsza i kanoniczna, zachowany dokładnie jeden `active`). Każdy dołączony produkt:
 * designId = model.id, pola wspólne wyczyszczone, jego obrazy przejmuje model; pola
 * per-size (rozmiar, cena, stan, konto…) zostają. Produkty już będące w jakimś modelu
 * są pomijane (np. wybrany przez pomyłkę inny model).
 */
export async function attachProductsToDesign(
  designId: string,
  productIds: string[],
): Promise<Design> {
  const uniqueIds = [...new Set(productIds)]
  const now = Date.now()
  return db.transaction('rw', db.products, db.designs, db.images, db.outbox, async () => {
    const design = await db.designs.get(designId)
    if (!design) throw new Error('Nie znaleziono modelu docelowego.')
    const loaded = await Promise.all(uniqueIds.map((id) => db.products.get(id)))
    const incoming = loaded.filter((p): p is Product => !!p && !p.designId)
    if (incoming.length === 0)
      throw new Error('Zaznacz przynajmniej jeden samodzielny produkt do dodania.')

    const dedup = (xs: string[]) => [...new Set(xs)]
    const photoIds = dedup([...design.photoIds, ...incoming.flatMap((p) => p.photoIds)])
    const generatedPhotoIds = dedup([
      ...design.generatedPhotoIds,
      ...incoming.flatMap((p) => p.generatedPhotoIds),
    ])
    const tags = dedup([...design.tags, ...incoming.flatMap((p) => p.tags)])

    // Zachowaj aktywny opis modelu; gdy model go nie miał — pierwszy scalony.
    const keepActiveId = design.descriptions.find((d) => d.active)?.id
    const descriptions = mergeDescriptions(
      [...design.descriptions, ...incoming.flatMap((p) => p.descriptions)],
      keepActiveId,
    )

    // Ogłoszenia: dotychczasowe modelu (albo odczytane z jego sztuk) + wnoszone przez
    // dołączane wystawione przedmioty. Model, który ich nie ma, nikogo nie zdejmuje z Vinted.
    const members = await db.products.where('designId').equals(designId).toArray()
    const listings = mergeListings(
      design.listings ?? listingsFromProducts(members),
      listingsFromProducts(incoming),
    )
    const updated: Design = {
      ...design,
      tags,
      photoIds,
      generatedPhotoIds,
      descriptions,
      ...(listings.length || design.listings ? { listings } : {}),
      updatedAt: now,
    }
    await stageWrite('designs', updated)
    // Dotychczasowe sztuki idą za ogłoszeniami (np. gdy dołączony przedmiot wniósł konto).
    if (listings.length) {
      for (const m of members) {
        if (!listingsFor(listings, m).length) continue
        const patch = memberListingPatch(m, listings)
        if (!patch) continue
        await stageWrite('products', { ...m, ...patch, updatedAt: now })
      }
    }

    // Przejmij obrazy dotąd należące do dołączanych produktów (obrazy modelu już mają designId).
    const takenIds = dedup(incoming.flatMap((p) => [...p.photoIds, ...p.generatedPhotoIds]))
    for (const img of await db.images.bulkGet(takenIds)) {
      if (!img) continue
      await stageWrite('images', { ...img, designId, productId: undefined, updatedAt: now })
    }

    for (const p of incoming) {
      const next = asDesignMember(p, designId, now)
      // Sztuka idzie za swoimi ogłoszeniami; bez nich model nie zdejmuje jej z Vinted.
      if (listingsFor(listings, next).length)
        Object.assign(next, memberListingPatch(next, listings))
      await stageWrite('products', next)
    }
    return updated
  })
}

/** Klonuje wiersz obrazu na własność produktu (nowy id, ten sam blob). */
async function cloneImageRow(
  img: ImageRecord,
  productId: string | undefined,
  now: number,
): Promise<string> {
  const newId = uid()
  await stageWrite('images', { ...img, id: newId, productId, designId: undefined, createdAt: now, updatedAt: now })
  if (img.blob) await db.blob_outbox.put({ id: newId })
  return newId
}

/**
 * Rozłącza CAŁY model: każdy członek dostaje KOPIĘ tożsamości, KOPIE obrazów
 * (klon bloba -> nowy ImageRecord) i kopie opisów; następnie model i jego
 * współdzielone obrazy są usuwane. Bezstratne (poza obrazami tylko w R2).
 */
export async function dissolveDesign(designId: string): Promise<void> {
  const now = Date.now()
  await db.transaction(
    'rw', [db.products, db.designs, db.images, db.outbox, db.blob_outbox],
    async () => {
      const design = await db.designs.get(designId)
      if (!design) return
      const members = await db.products.where('designId').equals(designId).toArray()
      // Model bez rozmiarów: nie ma komu dać kopii — rozłączenie byłoby cichym usunięciem.
      if (members.length === 0) return
      const present =(imgs: (ImageRecord | undefined)[]) =>
        imgs.filter((i): i is ImageRecord => !!i)
      const photos = present(await db.images.bulkGet(design.photoIds))
      const generated = present(await db.images.bulkGet(design.generatedPhotoIds))
      for (const m of members) {
        const photoIds: string[] = []
        for (const img of photos) photoIds.push(await cloneImageRow(img, m.id, now))
        const generatedPhotoIds: string[] = []
        for (const img of generated) generatedPhotoIds.push(await cloneImageRow(img, m.id, now))
        const next: Product = {
          ...m,
          designId: undefined,
          name: design.name,
          brand: design.brand,
          color: design.color,
          material: design.material,
          category: design.category,
          tags: [...design.tags],
          photoIds,
          generatedPhotoIds,
          // Zdjęcia są klonowane z nowymi id — ewentualna stara okładka byłaby wisząca.
          coverImageId: undefined,
          descriptions: design.descriptions.map((d) => ({ ...d })),
          updatedAt: now,
        }
        await stageWrite('products', next)
      }
      for (const imgId of [...design.photoIds, ...design.generatedPhotoIds]) {
        await stageDelete('images', imgId, now)
        await db.blob_outbox.delete(imgId)
      }
      await stageDelete('designs', designId, now)
    },
  )
}

/** Dodaje nowy, pusty rozmiar do modelu (odgórnie). Pola per-size z `seed`. */
export async function addSizeToDesign(
  designId: string,
  seed: Partial<Product> = {},
): Promise<Product> {
  const now = Date.now()
  const product: Product = {
    id: uid(),
    designId,
    name: '',
    condition: seed.condition ?? DEFAULT_CONDITION,
    currency: seed.currency ?? 'PLN',
    quantity: seed.quantity ?? 1,
    status: 'in_stock',
    photoIds: [],
    generatedPhotoIds: [],
    descriptions: [],
    tags: [],
    sizeLabel: seed.sizeLabel,
    accountId: seed.accountId,
    listingPrice: seed.listingPrice,
    purchasePrice: seed.purchasePrice,
    measurements: seed.measurements,
    createdAt: now,
    updatedAt: now,
  }
  // Odczyt modelu i zapis sztuki w jednej transakcji — ogłoszenia nie zmienią się pomiędzy.
  return db.transaction('rw', db.designs, db.products, db.outbox, async () => {
    // Nowa sztuka modelu (albo rozmiaru) wystawionego w całości jest od razu w jego ogłoszeniu.
    const design = await db.designs.get(designId)
    Object.assign(product, memberListingPatch(product, design?.listings))
    await stageWrite('products', product)
    return product
  })
}

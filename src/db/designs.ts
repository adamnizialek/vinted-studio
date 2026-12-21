import type { Design, Product } from './types'
import { DEFAULT_CONDITION } from '@/lib/constants'
import { uid } from '@/lib/id'
import {
  listingsFor,
  listingsFromProducts,
  memberListingPatch,
  mergeListings,
} from '@/lib/listing'
import { db } from './schema'
import { putEntity } from './writes'
import { asDesignMember, mergeDescriptions } from './designMember'

/**
 * Laczy >=2 SAMODZIELNE produkty w nowy model. `primaryId` zasiewa tozsamosc;
 * zdjecia/opisy/tagi WSZYSTKICH czlonkow sa scalane do modelu (dedup po id,
 * kolejnosc: primary pierwszy), co najwyzej jeden opis `active`. Kazdy czlonek:
 * designId = model.id, pola wspolne wyczyszczone; obrazy dostaja designId.
 */
export async function groupProducts(
  productIds: string[],
  primaryId: string,
): Promise<Design> {
  const uniqueIds = [...new Set(productIds)]
  if (uniqueIds.length < 2) throw new Error('Zaznacz co najmniej dwa produkty.')
  if (!uniqueIds.includes(primaryId)) throw new Error('Produkt glowny musi byc zaznaczony.')
  const now = Date.now()
  const designId = uid()
  return db.transaction('rw', db.products, db.designs, db.images, db.outbox, async () => {
    const loaded = await Promise.all(uniqueIds.map((id) => db.products.get(id)))
    const products = loaded.filter((p): p is Product => !!p && !p.designId)
    if (products.length < 2)
      throw new Error('Potrzebne co najmniej dwa samodzielne produkty (pozostale sa juz w modelu).')
    const primary = products.find((p) => p.id === primaryId)
    if (!primary) throw new Error('Nie znaleziono produktu glownego (lub jest juz w modelu).')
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
    await db.designs.put(design)
    await db.outbox.put({ table: 'designs', id: designId, deleted: 0, updatedAt: now })

    for (const imgId of [...photoIds, ...generatedPhotoIds]) {
      const img = await db.images.get(imgId)
      if (!img) continue
      await db.images.put({ ...img, designId, productId: undefined, updatedAt: now })
      await db.outbox.put({ table: 'images', id: imgId, deleted: 0, updatedAt: now })
    }

    for (const p of ordered) {
      const next = asDesignMember(p, designId, now)
      // Sztuka idzie za swoimi ogłoszeniami; bez nich model nie zdejmuje jej z Vinted.
      if (listingsFor(design.listings, next).length)
        Object.assign(next, memberListingPatch(next, design.listings))
      await db.products.put(next)
      await db.outbox.put({ table: 'products', id: p.id, deleted: 0, updatedAt: now })
    }
    return design
  })
}

/**
 * Dodaje istniejace, SAMODZIELNE produkty do JUZ istniejacego modelu. Odpowiednik
 * `groupProducts`, ale celem jest gotowy Design — nie tworzy nowego. Zdjecia/opisy/
 * tagi dolaczanych produktow sa scalane do modelu (dedup po id; tresc modelu jest
 * pierwsza i kanoniczna, zachowany dokladnie jeden `active`). Kazdy dolaczony produkt:
 * designId = model.id, pola wspolne wyczyszczone, jego obrazy przejmuje model; pola
 * per-size (rozmiar, cena, stan, konto…) zostaja. Produkty juz bedace w jakims modelu
 * sa pomijane (np. wybrany przez pomylke inny model).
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

    // Zachowaj aktywny opis modelu; gdy model go nie mial — pierwszy scalony.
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
    await db.designs.put(updated)
    // Dotychczasowe sztuki idą za ogłoszeniami (np. gdy dołączony przedmiot wniósł konto).
    if (listings.length) {
      for (const m of members) {
        if (!listingsFor(listings, m).length) continue
        const patch = memberListingPatch(m, listings)
        if (!patch) continue
        await db.products.put({ ...m, ...patch, updatedAt: now })
        await db.outbox.put({ table: 'products', id: m.id, deleted: 0, updatedAt: now })
      }
    }
    await db.outbox.put({ table: 'designs', id: designId, deleted: 0, updatedAt: now })

    // Przejmij obrazy dotad nalezace do dolaczanych produktow (obrazy modelu juz maja designId).
    for (const imgId of dedup(incoming.flatMap((p) => [...p.photoIds, ...p.generatedPhotoIds]))) {
      const img = await db.images.get(imgId)
      if (!img) continue
      await db.images.put({ ...img, designId, productId: undefined, updatedAt: now })
      await db.outbox.put({ table: 'images', id: imgId, deleted: 0, updatedAt: now })
    }

    for (const p of incoming) {
      const next = asDesignMember(p, designId, now)
      // Sztuka idzie za swoimi ogłoszeniami; bez nich model nie zdejmuje jej z Vinted.
      if (listingsFor(listings, next).length)
        Object.assign(next, memberListingPatch(next, listings))
      await db.products.put(next)
      await db.outbox.put({ table: 'products', id: p.id, deleted: 0, updatedAt: now })
    }
    return updated
  })
}

/** Klonuje wiersz obrazu na wlasnosc produktu (nowy id, ten sam blob). */
async function cloneImageRow(
  id: string,
  productId: string | undefined,
  now: number,
): Promise<string | null> {
  const img = await db.images.get(id)
  if (!img) return null
  const newId = uid()
  await db.images.put({ ...img, id: newId, productId, designId: undefined, createdAt: now, updatedAt: now })
  await db.outbox.put({ table: 'images', id: newId, deleted: 0, updatedAt: now })
  if (img.blob) await db.blob_outbox.put({ id: newId })
  return newId
}

/**
 * Rozlacza CALY model: kazdy czlonek dostaje KOPIE tozsamosci, KOPIE obrazow
 * (klon bloba -> nowy ImageRecord) i kopie opisow; nastepnie model i jego
 * wspoldzielone obrazy sa usuwane. Bezstratne (poza obrazami tylko w R2).
 */
export async function dissolveDesign(designId: string): Promise<void> {
  const now = Date.now()
  await db.transaction(
    'rw', [db.products, db.designs, db.images, db.outbox, db.blob_outbox],
    async () => {
      const design = await db.designs.get(designId)
      if (!design) return
      const members = await db.products.where('designId').equals(designId).toArray()
      for (const m of members) {
        const photoIds: string[] = []
        for (const imgId of design.photoIds) {
          const nid = await cloneImageRow(imgId, m.id, now)
          if (nid) photoIds.push(nid)
        }
        const generatedPhotoIds: string[] = []
        for (const imgId of design.generatedPhotoIds) {
          const nid = await cloneImageRow(imgId, m.id, now)
          if (nid) generatedPhotoIds.push(nid)
        }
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
        await db.products.put(next)
        await db.outbox.put({ table: 'products', id: m.id, deleted: 0, updatedAt: now })
      }
      for (const imgId of [...design.photoIds, ...design.generatedPhotoIds]) {
        await db.images.delete(imgId)
        await db.outbox.put({ table: 'images', id: imgId, deleted: 1, updatedAt: now })
        await db.blob_outbox.delete(imgId)
      }
      await db.designs.delete(designId)
      await db.outbox.put({ table: 'designs', id: designId, deleted: 1, updatedAt: now })
    },
  )
}

/** Dodaje nowy, pusty rozmiar do modelu (odgornie). Pola per-size z `seed`. */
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
  // Nowa sztuka modelu (albo rozmiaru) wystawionego w całości jest od razu w jego ogłoszeniu.
  const design = await db.designs.get(designId)
  Object.assign(product, memberListingPatch(product, design?.listings))
  return putEntity('products', product)
}

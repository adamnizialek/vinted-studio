#!/usr/bin/env node
// Dostarczone zamówienia z AliExpress → Magazyn Vinted Studio, bez duplikatów.
// Każda para/sztuka to osobna pozycja „W magazynie” pod modelem, z kosztem (suma zamówienia
// z wysyłką ÷ liczba sztuk) i notatką z numerem zamówienia. Zamówienie, które już jest w Magazynie
// (ten sam numer w kluczu importu albo w notatce), nie jest dodawane drugi raz; jego sztuki
// „Zamówione” przechodzą na „W magazynie”.
//
// Uruchomienie (Node 22.18+/24, bez kompilacji):
//   node scripts/stock.ts plan --json zamowienia.json     # co by się zmieniło (tylko odczyt)
//   node scripts/stock.ts add  --json zamowienia.json     # zapis + sprawdzenie na serwerze
//   node scripts/stock.ts check <nr>[:<sztuk>][,…]         # exit 0 gdy wszystkie są „W magazynie”
//
// zamowienia.json: tablica DeliveredOrder (src/lib/orderStock.ts) z opcjonalnym
//   "photo": { "url": "<pełne zdjęcie>", "thumbUrl": "<miniatura ≤ 400 px>", "width": 800, "height": 800 }
// dla nowego modelu. Tylko zamówienia już DOSTARCZONE: w drodze nie wpisujemy.

import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { Design, ImageRecord, Product } from '../src/db/types.ts'
import { orderStockStatus, planOrderStock, type DeliveredOrder } from '../src/lib/orderStock.ts'
import { BASE, fail, live, sync, token } from './syncClient.ts'

interface OrderInput extends DeliveredOrder {
  photo?: { url: string; thumbUrl: string; width: number; height: number }
}

const args = process.argv.slice(2)
const cmd = args[0]

async function load() {
  const { cursor, pull } = await sync({ cursor: 0 })
  return { cursor, products: live<Product>(pull.products), designs: live<Design>(pull.designs) }
}

// `check <nr>[:<sztuk>][,…]`: read-only; exit 0 only when every order stands in Magazyn (with at least
// that many units when given) and none is still „Zamówione”.
if (cmd === 'check') {
  const want = (args[1] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [orderNo, units] = s.split(':')
      return { orderNo, units: units ? Number(units) : undefined }
    })
  if (!want.length || want.some((w) => !/^\d{10,}$/.test(w.orderNo) || (w.units != null && !(w.units > 0))))
    fail('użycie: check <nr>[:<sztuk>][,…] (nr = numer zamówienia, same cyfry)')
  const { missing, short, stillIncoming } = orderStockStatus(want, (await load()).products)
  for (const n of missing) console.log(`brak w Magazynie: ${n}`)
  for (const n of short) console.log(`za mało sztuk w Magazynie: ${n}`)
  for (const n of stillIncoming) console.log(`nadal „Zamówione”: ${n}`)
  if (missing.length || short.length || stillIncoming.length) process.exit(1)
  console.log(`wszystkie ${want.length} zamówienia są w Magazynie`)
  process.exit(0)
}

const jsonPath = args[args.indexOf('--json') + 1]
if (!['plan', 'add'].includes(cmd) || !args.includes('--json') || !jsonPath) {
  console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 16).join('\n'))
  process.exit(cmd ? 1 : 0)
}

const orders = JSON.parse(readFileSync(jsonPath, 'utf8')) as OrderInput[]

async function fetchBytes(url: string): Promise<{ bytes: Buffer; mime: string }> {
  const res = await fetch(url)
  if (!res.ok) fail(`zdjęcie ${url}: HTTP ${res.status}`)
  const mime = res.headers.get('content-type')?.split(';')[0].trim() ?? ''
  if (!mime.startsWith('image/')) fail(`zdjęcie ${url}: to nie obraz (${mime || 'brak typu'})`)
  return { bytes: Buffer.from(await res.arrayBuffer()), mime }
}

const pln = (n: number) => n.toFixed(2).replace('.', ',') + ' zł'

async function main() {
  const state = await load()
  const now = Date.now()
  const photoIds = new Map<string, string>()
  for (const o of orders) if (o.photo) photoIds.set(o.orderNo, randomUUID())
  const plan = planOrderStock(
    orders.map((o) => ({ ...o, photoId: o.photoId ?? photoIds.get(o.orderNo) })),
    state.products,
    state.designs,
    { now, newId: randomUUID },
  )
  // Only the photos of models really being created get uploaded.
  const usedPhotos = new Set(plan.newDesigns.flatMap((d) => d.photoIds))

  const names = new Map([...state.designs, ...plan.newDesigns].map((d) => [d.id, d.name]))
  for (const o of orders) {
    const mine = plan.newProducts.filter((p) => p.importKey?.startsWith(`aliexpress:${o.orderNo}:`))
    if (mine.length) {
      const sizes = mine.map((p) => p.sizeLabel).join(', ')
      console.log(`+ ${o.orderNo}: ${mine.length} × „${names.get(mine[0].designId!)?.slice(0, 50)}” (${sizes}), ${pln(mine[0].purchasePrice ?? 0)}/szt.`)
    }
  }
  for (const p of plan.promoted) console.log(`→ W magazynie: ${names.get(p.designId ?? '')?.slice(0, 50) ?? p.name} ${p.sizeLabel ?? ''}`)
  for (const n of plan.alreadyInStock) console.log(`= ${n}: już w Magazynie, pomijam`)
  for (const d of plan.newDesigns) console.log(`nowy model: „${d.name.slice(0, 60)}”${d.photoIds.length ? ' ze zdjęciem' : ''}`)
  if (cmd === 'plan') return

  if (!plan.newProducts.length && !plan.promoted.length) return console.log('nic do zapisania')
  // A new model without a photo is almost always a near-miss on an existing model's name:
  // refuse it, so the order gets its designId instead of a second, photo-less model.
  const bare = plan.newDesigns.filter((d) => d.photoIds.length === 0)
  if (bare.length) fail(`nowy model bez zdjęcia („${bare[0].name.slice(0, 50)}”): podaj designId istniejącego modelu albo photo`)

  // Photos first (bytes to R2, then the record), so a model never points at a missing image.
  const images: ImageRecord[] = []
  for (const o of orders) {
    const id = photoIds.get(o.orderNo)
    if (!o.photo || !id || !usedPhotos.has(id)) continue
    const full = await fetchBytes(o.photo.url)
    const thumb = await fetchBytes(o.photo.thumbUrl)
    const put = await fetch(`${BASE}/api/blob/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${await token()}`, 'content-type': full.mime },
      body: new Uint8Array(full.bytes),
    })
    if (!put.ok) fail(`wysyłka zdjęcia: HTTP ${put.status}`)
    const designId = plan.newDesigns.find((d) => d.photoIds.includes(id))?.id
    images.push({
      id,
      mime: full.mime,
      width: o.photo.width,
      height: o.photo.height,
      thumb: `data:${thumb.mime};base64,${thumb.bytes.toString('base64')}`,
      kind: 'product',
      designId,
      createdAt: now,
      updatedAt: now,
    })
  }

  const row = <T extends { id: string }>(data: T) => ({ id: data.id, deleted: 0, updatedAt: now, data })
  await sync({
    cursor: state.cursor,
    push: {
      ...(images.length ? { images: images.map(row) } : {}),
      ...(plan.newDesigns.length ? { designs: plan.newDesigns.map(row) } : {}),
      products: [...plan.newProducts, ...plan.promoted].map(row),
    },
  })

  // Read back from the server: every planned unit must be there.
  const after = await load()
  const have = new Set(after.products.map((p) => p.id))
  const missing = [...plan.newProducts, ...plan.promoted].filter((p) => !have.has(p.id))
  if (missing.length) fail(`po zapisie brakuje ${missing.length} sztuk na serwerze`)
  const again = planOrderStock(orders, after.products, after.designs, { now, newId: randomUUID })
  if (again.newProducts.length) fail('ponowny plan nadal chce dodawać: duplikat grozi przy następnym uruchomieniu')
  console.log(`zapisane i sprawdzone na serwerze: ${plan.newProducts.length} nowych, ${plan.promoted.length} przeniesionych; razem sztuk ${after.products.length}`)
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)))

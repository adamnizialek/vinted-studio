import { describe, it, expect, beforeEach, vi } from 'vitest'
import { db, putEntity } from '@/db/db'
import type { AppSettings, Design, GeneratedImageMeta, ImageRecord, Product } from '@/db/types'

// Obrazy (canvas/DOM) i Gemini (płatne API) są poza zakresem: atrapy zapisują minimalny
// rekord obrazu i zwracają stały tekst, więc test sprawdza tylko składanie zestawu.
let genSeq = 0
vi.mock('@/lib/images', () => ({
  blobToBase64: vi.fn(async () => 'AAAA'),
  getImageBlob: vi.fn(async () => new Blob(['x'], { type: 'image/jpeg' })),
  addImageFromFile: vi.fn(),
  addGeneratedImage: vi.fn(async (_b64: string, mime: string, meta: GeneratedImageMeta): Promise<ImageRecord> => {
    const rec: ImageRecord = {
      id: `gen-${++genSeq}`,
      mime,
      width: 1536,
      height: 2048,
      thumb: 'data:image/jpeg;base64,xx',
      kind: 'generated',
      meta,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    await putEntity('images', rec)
    return rec
  }),
}))
vi.mock('@/lib/gemini', () => ({
  GeminiError: class extends Error {},
  generateImage: vi.fn(async () => ({ images: [{ base64: 'AAAA', mime: 'image/jpeg' }] })),
  extractFromImages: vi.fn(async () =>
    JSON.stringify({ title: 'czarne kowbojki z plisą damskie', description: 'Nowy opis.', warnings: [] }),
  ),
}))

import { extractFromImages, generateImage } from '@/lib/gemini'
import { addImageFromFile } from '@/lib/images'
import { addPhonePhoto, prepareDraft } from '@/lib/draftGenerator'
import { draftQueue, relistState } from '@/lib/listingDraft'

const settings = { geminiApiKey: 'k', imageModel: 'img-model', textModel: 'txt-model' } as AppSettings

const img = (id: string, createdAt: number): ImageRecord => ({
  id,
  mime: 'image/jpeg',
  width: 3024,
  height: 4032,
  thumb: 'data:image/jpeg;base64,xx',
  kind: 'product',
  designId: 'd',
  createdAt,
  updatedAt: createdAt,
})

const unit = (over: Partial<Product>): Product => ({
  id: 'u',
  name: '',
  condition: 'nowy_bez_metki',
  currency: 'PLN',
  quantity: 1,
  status: 'in_stock',
  photoIds: [],
  generatedPhotoIds: [],
  descriptions: [],
  tags: [],
  designId: 'd',
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

async function seed(photoIds: string[]) {
  await db.images.bulkPut([img('orig', 100), img('phone', 900), img('g-old', 60)])
  const design: Design = {
    id: 'd',
    name: 'Kowbojki',
    tags: [],
    photoIds,
    generatedPhotoIds: ['g-old'],
    descriptions: [],
    listingDraft: {
      title: 'kowbojki damskie czarne plisowane',
      description: 'Stary opis.',
      photoIds: ['g-old'],
      source: 'gemini',
      createdAt: 50,
      updatedAt: 50,
    },
    createdAt: 1,
    updatedAt: 1,
  }
  await db.designs.put(design)
  await db.products.bulkPut([unit({ id: 'u1', status: 'listed', listedAt: 500 }), unit({ id: 'u2' })])
}

async function queueItem() {
  return draftQueue(await db.products.toArray(), await db.designs.toArray())[0]
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
  vi.clearAllMocks()
  genSeq = 0
})

describe('prepareDraft — relist set', () => {
  it('builds phone cover + AI in the next scene + rewritten text, and remembers the scene', async () => {
    await seed(['orig', 'phone'])
    const item = await queueItem()
    expect(relistState(item)).toBe('needed')

    const saved = await prepareDraft(item, { settings, text: false, photos: false, relist: true, sales: [] })

    // Bez modelki: jedno zdjęcie AI, produkt w scenerii „Uliczny” (pierwszy szkic był w Studio),
    // generowane z oryginału, nie ze zdjęcia z telefonu.
    expect(generateImage).toHaveBeenCalledTimes(1)
    const [prompt, inputs] = vi.mocked(generateImage).mock.calls[0]
    expect(prompt).toContain('wooden bench on a city street')
    expect(inputs).toHaveLength(1)
    expect(saved.photoIds).toEqual(['phone', 'gen-1'])
    expect(saved.sceneId).toBe('street')
    expect(saved.relistSetAt).toBeGreaterThan(500)

    // Nowy tekst pisany względem poprzedniego ogłoszenia.
    const textPrompt = vi.mocked(extractFromImages).mock.calls[0][0]
    expect(textPrompt).toContain('Tytuł: kowbojki damskie czarne plisowane')
    expect(saved.title).toBe('czarne kowbojki z plisą damskie')
    expect(saved.source).toBe('gemini')

    expect((await db.designs.get('d'))?.listingSceneIds).toEqual(['studio', 'street'])
    expect(relistState(await queueItem())).toBe('ready')
  })

  it('rotates to a different scene on the next relist', async () => {
    await seed(['orig', 'phone'])
    await db.designs.update('d', { listingSceneIds: ['studio', 'street'] })
    const saved = await prepareDraft(await queueItem(), { settings, text: false, photos: false, relist: true, sales: [] })
    expect(saved.sceneId).toBe('mirror')
    expect((await db.designs.get('d'))?.listingSceneIds).toEqual(['studio', 'street', 'mirror'])
  })

  it('asks for the phone photo before spending anything', async () => {
    await seed(['orig'])
    await expect(
      prepareDraft(await queueItem(), { settings, text: false, photos: false, relist: true, sales: [] }),
    ).rejects.toThrow('zdjęcie z telefonu')
    expect(generateImage).not.toHaveBeenCalled()
    expect(extractFromImages).not.toHaveBeenCalled()
  })

  it('keeps a full-size phone photo as an original and refuses one below 2K', async () => {
    await seed(['orig'])
    vi.mocked(addImageFromFile).mockImplementation(async (_f, _k, links) => {
      const rec = { ...img('phone-new', Date.now()), designId: links?.designId }
      await putEntity('images', rec)
      return rec
    })
    await addPhonePhoto({ kind: 'design', key: 'd' }, new Blob(['x']))
    expect((await db.designs.get('d'))?.photoIds).toEqual(['orig', 'phone-new'])
    expect(vi.mocked(addImageFromFile).mock.calls[0][3]).toEqual({ preserveResolution: true })

    vi.mocked(addImageFromFile).mockImplementation(async () => {
      const rec = { ...img('small', Date.now()), width: 1200, height: 1600 }
      await putEntity('images', rec)
      return rec
    })
    await expect(addPhonePhoto({ kind: 'design', key: 'd' }, new Blob(['x']))).rejects.toThrow('2048')
    expect((await db.designs.get('d'))?.photoIds).toEqual(['orig', 'phone-new'])
    expect(await db.images.get('small')).toBeUndefined()
  })

  it('plain new photos drop the relist mark (they are Studio shots without the phone cover)', async () => {
    await seed(['orig', 'phone'])
    await prepareDraft(await queueItem(), { settings, text: false, photos: false, relist: true, sales: [] })
    const saved = await prepareDraft(await queueItem(), { settings, text: false, photos: true, sales: [] })
    expect(saved.relistSetAt).toBeUndefined()
    expect(relistState(await queueItem())).toBe('needed')
  })
})

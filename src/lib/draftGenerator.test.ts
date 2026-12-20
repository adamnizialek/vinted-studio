import { describe, it, expect, beforeEach, vi } from 'vitest'
import { db, putEntity } from '@/db/db'
import type { AiModel, AppSettings, Design, GeneratedImageMeta, ImageRecord, Product } from '@/db/types'

// Obrazy (canvas/DOM) i Gemini (płatne API) są poza zakresem: atrapy zapisują minimalny
// rekord obrazu i zwracają stały tekst, więc test sprawdza tylko składanie zestawu.
let genSeq = 0
vi.mock('@/lib/images', () => ({
  blobToBase64: vi.fn(async () => 'AAAA'),
  getImageBlob: vi.fn(async () => new Blob(['x'], { type: 'image/jpeg' })),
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
  GeminiError: class extends Error {
    constructor(m: string, public status?: number, public retryable = false, public code?: string) {
      super(m)
    }
  },
  generateImage: vi.fn(async () => ({ images: [{ base64: 'AAAA', mime: 'image/jpeg' }] })),
  extractFromImages: vi.fn(async () =>
    JSON.stringify({ title: 'czarne kowbojki z plisą damskie', description: 'Nowy opis.', warnings: [] }),
  ),
}))

import { extractFromImages, GeminiError, generateImage } from '@/lib/gemini'
import { prepareDraft } from '@/lib/draftGenerator'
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
  await db.images.bulkPut([img('orig', 100), img('g-old', 60)])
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

const model = (id: string): AiModel => ({
  id,
  name: id === 'm1' ? 'Ola' : 'Kasia',
  referenceImageIds: [`ref-${id}`],
  createdAt: id === 'm1' ? 1 : 2,
  updatedAt: 1,
})

async function addModels(...ids: string[]) {
  for (const id of ids) {
    await db.images.put({ ...img(`ref-${id}`, 10), kind: 'reference', designId: undefined, modelId: id })
    await db.models.put(model(id))
  }
}

const relistRun = async (over: Partial<Parameters<typeof prepareDraft>[1]> = {}) =>
  prepareDraft(await queueItem(), { settings, text: false, photos: false, relist: true, sales: [], ...over })

const prompts = () => vi.mocked(generateImage).mock.calls.map((c) => c[0])

describe('prepareDraft — relist set (all AI, from the product photos)', () => {
  it('makes 4 new photos from the AliExpress photos alone: 2 on an AI model, 2 of the product, each in a new scene', async () => {
    await seed(['orig'])
    await addModels('m1')
    const item = await queueItem()
    expect(relistState(item)).toBe('needed')

    const saved = await relistRun()

    // Pierwszy szkic był w „Studio”: zestaw bierze 4 inne scenerie; detal tylko dla produktu.
    expect(generateImage).toHaveBeenCalledTimes(4)
    const p = prompts()
    expect(p[0]).toContain('virtual try-on')
    expect(p[0]).toContain('city street')
    expect(p[1]).toContain('virtual try-on')
    expect(p[1]).toContain('mirror selfie')
    expect(p[2]).toContain('cozy bright home interior')
    expect(p[3]).toContain('Close-up detail shot')
    // Na modelce: zdjęcie modelki + oryginał produktu; produkt: sam oryginał. Nic od właściciela.
    expect(vi.mocked(generateImage).mock.calls[0][1]).toHaveLength(2)
    expect(vi.mocked(generateImage).mock.calls[2][1]).toHaveLength(1)
    expect(saved.photoIds).toEqual(['gen-1', 'gen-2', 'gen-3', 'gen-4'])
    expect(saved.photoIds).not.toContain('orig')
    expect(saved.sceneId).toBe('street')
    expect(saved.modelId).toBe('m1')
    expect(saved.relistSetAt).toBeGreaterThan(500)

    // Nowy tekst pisany względem poprzedniego ogłoszenia.
    const textPrompt = vi.mocked(extractFromImages).mock.calls[0][0]
    expect(textPrompt).toContain('Tytuł: kowbojki damskie czarne plisowane')
    expect(saved.title).toBe('czarne kowbojki z plisą damskie')

    const d = await db.designs.get('d')
    // Historia okładek: następna okładka będzie w innej scenerii.
    expect(d?.listingSceneIds).toEqual(['studio', 'street'])
    expect(d?.listingModelIds).toEqual(['m1'])
    expect(relistState(await queueItem())).toBe('ready')
  })

  it('rotates scenes and the AI model on the next relist', async () => {
    await seed(['orig'])
    await addModels('m1', 'm2')
    await db.designs.update('d', {
      listingSceneIds: ['studio', 'street', 'mirror', 'home', 'closeup'],
      listingModelIds: ['m1'],
    })
    const saved = await relistRun()
    expect(saved.modelId).toBe('m2')
    expect(saved.sceneId).toBe('studio')
    expect(prompts()[1]).toContain('city street')
    expect((await db.designs.get('d'))?.listingModelIds).toEqual(['m1', 'm2'])
  })

  it('uses the model picked on the screen when there is one', async () => {
    await seed(['orig'])
    await addModels('m1', 'm2')
    const saved = await relistRun({ modelId: 'm2' })
    expect(saved.modelId).toBe('m2')
  })

  it('without AI models makes 4 product photos in 4 scenes', async () => {
    await seed(['orig'])
    const saved = await relistRun()
    expect(generateImage).toHaveBeenCalledTimes(4)
    expect(prompts().some((x) => x.includes('virtual try-on'))).toBe(false)
    expect(saved.photoIds).toHaveLength(4)
    expect(saved.modelId).toBeUndefined()
  })

  it('needs the product photos and spends nothing without them', async () => {
    await seed([])
    await expect(relistRun()).rejects.toThrow('Brak zdjęć produktu')
    expect(generateImage).not.toHaveBeenCalled()
    expect(extractFromImages).not.toHaveBeenCalled()
  })

  it('keeps the paid photos when one shot fails, and says so', async () => {
    await seed(['orig'])
    vi.mocked(generateImage).mockRejectedValueOnce(new Error('timeout'))
    const saved = await relistRun()
    expect(saved.photoIds).toHaveLength(3)
    expect(saved.warnings?.some((w) => w.startsWith('Nie wyszło 1 z 4'))).toBe(true)
    expect(relistState(await queueItem())).toBe('ready')
  })

  it('stops the set at once on a billing error', async () => {
    await seed(['orig'])
    vi.mocked(generateImage).mockRejectedValueOnce(new GeminiError('billing', 429, false, 'billing'))
    await expect(relistRun()).rejects.toThrow('billing')
    expect(generateImage).toHaveBeenCalledTimes(1)
  })

  it('records the scene of the cover that was actually made', async () => {
    await seed(['orig'])
    vi.mocked(generateImage).mockRejectedValueOnce(new Error('timeout'))
    const saved = await relistRun()
    // Bez modelki: plan street, mirror, home, closeup; street nie wyszedł, okładka to mirror.
    expect(saved.sceneId).toBe('mirror')
    expect((await db.designs.get('d'))?.listingSceneIds).toEqual(['studio', 'mirror'])
  })

  it('a billing error mid-set keeps the paid photos in the draft, then reports the error', async () => {
    await seed(['orig'])
    vi.mocked(generateImage)
      .mockResolvedValueOnce({ images: [{ base64: 'AAAA', mime: 'image/jpeg' }] } as never)
      .mockResolvedValueOnce({ images: [{ base64: 'AAAA', mime: 'image/jpeg' }] } as never)
      .mockRejectedValueOnce(new GeminiError('billing', 429, false, 'billing'))
    await expect(relistRun()).rejects.toThrow('billing')
    expect(generateImage).toHaveBeenCalledTimes(3)
    const draft = (await queueItem()).draft
    expect(draft?.photoIds).toEqual(['gen-1', 'gen-2'])
    expect(draft?.title).toBe('czarne kowbojki z plisą damskie')
    expect(draft?.warnings?.some((w) => w.startsWith('Nie wyszło 2 z 4'))).toBe(true)
  })

  it('writes the text before paying for photos, so a failed text spends nothing on images', async () => {
    await seed(['orig'])
    vi.mocked(extractFromImages).mockRejectedValueOnce(new Error('timeout'))
    await expect(relistRun()).rejects.toThrow('timeout')
    expect(generateImage).not.toHaveBeenCalled()
  })

  it('picks the oldest model on a tie, as the screen shows it (not by id order)', async () => {
    await seed(['orig'])
    for (const [id, createdAt] of [['z-old', 1], ['a-new', 2]] as const) {
      await db.images.put({ ...img(`ref-${id}`, 10), kind: 'reference', designId: undefined, modelId: id })
      await db.models.put({ ...model(id), createdAt })
    }
    const saved = await relistRun()
    expect(saved.modelId).toBe('z-old')
  })

  it('does not claim a model when its photos could not be made', async () => {
    await seed(['orig'])
    await addModels('m1')
    await db.images.delete('ref-m1')
    const saved = await relistRun()
    expect(saved.photoIds).toHaveLength(2)
    expect(saved.modelId).toBeUndefined()
    expect(saved.warnings?.some((w) => w.startsWith('Nie wyszło 2 z 4'))).toBe(true)
    expect((await db.designs.get('d'))?.listingModelIds).toBeUndefined()
  })

  it('a fresh set of photos for a ready set keeps its new text', async () => {
    await seed(['orig'])
    await relistRun()
    vi.mocked(generateImage).mockClear()
    const again = await relistRun()
    expect(generateImage).toHaveBeenCalledTimes(4)
    expect(extractFromImages).toHaveBeenCalledTimes(1)
    expect(again.title).toBe('czarne kowbojki z plisą damskie')
    expect(again.warnings ?? []).not.toContainEqual(expect.stringMatching(/^Nie wyszło/))
  })

  it('plain new photos drop the relist mark (they are the same Studio shots as the first draft)', async () => {
    await seed(['orig'])
    await relistRun()
    const saved = await relistRun({ relist: false, photos: true })
    expect(saved.relistSetAt).toBeUndefined()
    expect(relistState(await queueItem())).toBe('needed')
  })
})

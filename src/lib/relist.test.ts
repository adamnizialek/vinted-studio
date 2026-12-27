// Kolejne wystawienie tej samej rzeczy: rotacja scenerii i modelek, stan zestawu, prompt.
import { describe, it, expect } from 'vitest'
import type { Design, ListingDraft, Product } from '@/db/types'
import { buildDraftPrompt, draftQueue, lastListedAt, relistState } from './listingDraft'
import {
  buildPhotoPrompt,
  nextRelistScene,
  RELIST_SET_SIZE,
  relistModelId,
  relistShots,
  SCENE_PRESETS,
  withRelistScene,
} from './prompts'

const product = (over: Partial<Product> = {}): Product => ({
  id: over.id ?? 'p',
  name: 'Kowbojki',
  condition: 'nowy_bez_metki',
  currency: 'PLN',
  quantity: 1,
  status: 'in_stock',
  photoIds: [],
  generatedPhotoIds: [],
  descriptions: [],
  tags: [],
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

const design = (over: Partial<Design> = {}): Design => ({
  id: over.id ?? 'd',
  name: 'Kowbojki',
  tags: [],
  photoIds: ['img1'],
  generatedPhotoIds: [],
  descriptions: [],
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

const draft = (over: Partial<ListingDraft> = {}): ListingDraft => ({
  title: 'kowbojki czarne damskie',
  description: 'Opis',
  photoIds: ['g1'],
  source: 'gemini',
  createdAt: 100,
  updatedAt: 100,
  ...over,
})

describe('nextRelistScene', () => {
  it('starts after the first draft’s Studio and never repeats the last scene', () => {
    let used: string[] | undefined
    const picked: string[] = []
    for (let i = 0; i < 12; i++) {
      const s = nextRelistScene(used).id
      const last = used?.length ? used[used.length - 1] : 'studio'
      expect(s).not.toBe(last)
      picked.push(s)
      used = withRelistScene(used, s)
    }
    // Pierwsze cztery to scenerie inne niż Studio, potem pełna rotacja przez wszystkie 5.
    expect(picked.slice(0, 4)).toEqual(['street', 'mirror', 'home', 'closeup'])
    expect(new Set(picked.slice(4, 9)).size).toBe(SCENE_PRESETS.length)
  })

  it('seeds an empty history with Studio when recording the first relist scene', () => {
    expect(withRelistScene(undefined, 'street')).toEqual(['studio', 'street'])
    expect(withRelistScene(['studio', 'street'], 'mirror')).toEqual(['studio', 'street', 'mirror'])
  })
})

describe('relistShots', () => {
  it('gives 4 shots in 4 different scenes, 2 on the model, never a close-up on the model', () => {
    let used: string[] | undefined
    const covers: string[] = []
    for (let i = 0; i < 6; i++) {
      const shots = relistShots(used, true)
      expect(shots).toHaveLength(RELIST_SET_SIZE)
      expect(new Set(shots.map((s) => s.sceneId)).size).toBe(RELIST_SET_SIZE)
      expect(shots.filter((s) => s.onModel)).toHaveLength(2)
      expect(shots.some((s) => s.onModel && s.sceneId === 'closeup')).toBe(false)
      // Okładka jest w innej scenerii niż poprzednia okładka; ostatnie zdjęcie to detal.
      const prevCover = used ? used[used.length - 1] : 'studio'
      expect(shots[0].sceneId).not.toBe(prevCover)
      expect(shots[3]).toEqual({ sceneId: 'closeup', onModel: false })
      covers.push(shots[0].sceneId)
      used = withRelistScene(used, shots[0].sceneId)
    }
    // Okładki krążą po wszystkich 4 scenach całej sylwetki, nie po dwóch na zmianę.
    expect(covers.slice(0, 4)).toEqual(['street', 'mirror', 'home', 'studio'])
  })

  it('without a model gives 4 product shots', () => {
    const shots = relistShots(undefined, false)
    expect(shots.map((s) => s.sceneId)).toEqual(['street', 'mirror', 'home', 'closeup'])
    expect(shots.every((s) => !s.onModel)).toBe(true)
  })
})

describe('relistModelId', () => {
  const models = [{ id: 'a' }, { id: 'b' }]
  it('takes the picked model, else the one least recently used on this item', () => {
    expect(relistModelId(models, ['a'], 'a')).toBe('a')
    expect(relistModelId(models, undefined)).toBe('a')
    expect(relistModelId(models, ['a'])).toBe('b')
    expect(relistModelId(models, ['a', 'b'])).toBe('a')
    expect(relistModelId(models, ['a'], 'gone')).toBe('b')
    expect(relistModelId([], ['a'])).toBeUndefined()
  })
})

describe('relistState', () => {
  it('is none for something never listed', () => {
    const [it0] = draftQueue([product({ id: 'u1', designId: 'd' })], [design({ listingDraft: draft() })])
    expect(lastListedAt(it0)).toBeNull()
    expect(relistState(it0)).toBe('none')
  })

  it('needs a fresh set once a unit was listed after the set was made', () => {
    const units = [
      product({ id: 'u1', designId: 'd', status: 'listed', listedAt: 500 }),
      product({ id: 'u2', designId: 'd' }),
    ]
    const [it0] = draftQueue(units, [design({ listingDraft: draft() })])
    expect(lastListedAt(it0)).toBe(500)
    expect(relistState(it0)).toBe('needed')

    const [it1] = draftQueue(units, [design({ listingDraft: draft({ relistSetAt: 600 }) })])
    expect(relistState(it1)).toBe('ready')

    // Kolejne wystawienie po zestawie: znowu potrzebny nowy.
    const later = [{ ...units[0], listedAt: 700 }, units[1]]
    const [it2] = draftQueue(later, [design({ listingDraft: draft({ relistSetAt: 600 }) })])
    expect(relistState(it2)).toBe('needed')
  })

  it('counts design listings and old sold units without a listing date', () => {
    const units = [
      product({ id: 'u1', designId: 'd', status: 'sold', soldAt: 300 }),
      product({ id: 'u2', designId: 'd' }),
    ]
    const [it0] = draftQueue(units, [design({ listings: [{ accountId: 'a', since: 800, productId: 'u9' }] })])
    expect(lastListedAt(it0)).toBe(800)
    expect(relistState(it0)).toBe('needed')
  })

  it('treats a single product taken back to stock as listed before', () => {
    const [it0] = draftQueue([product({ id: 's', listedAt: 400 })], [])
    expect(relistState(it0)).toBe('needed')
  })
})

describe('relist prompts', () => {
  it('asks for a rewrite against the previous listing text', () => {
    const [it0] = draftQueue([product({ id: 's', listedAt: 400 })], [])
    const p = buildDraftPrompt(it0, true, { title: 'kowbojki czarne', description: 'Stary opis' })
    expect(p).toContain('Tytuł: kowbojki czarne')
    expect(p).toContain('Opis: Stary opis')
    expect(p).toContain('innymi słowami')
    expect(buildDraftPrompt(it0, true)).not.toContain('Poprzednie ogłoszenie')
  })

  it('stages the product in the chosen scene instead of the studio backdrop', () => {
    const staged = buildPhotoPrompt({ mode: 'enhance', sceneId: 'street', staged: true })
    expect(staged).toContain('wooden bench on a city street')
    expect(staged).not.toContain('seamless neutral studio background')
    const plain = buildPhotoPrompt({ mode: 'enhance', sceneId: 'street' })
    expect(plain).toContain('seamless neutral studio background')
  })
})

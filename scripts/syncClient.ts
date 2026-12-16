// Shared sync client for the CLI scripts (drafts.ts, stock.ts): the token and one sync call.
// Token: VINTED_STUDIO_TOKEN, file ~/.vinted-studio/token, or (on this computer) from Chrome.

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join } from 'node:path'
export const BASE = (process.env.VINTED_STUDIO_URL ?? 'https://vinted-studio.pages.dev').replace(/\/$/, '')

export function fail(msg: string): never {
  console.error(`${process.argv[1]?.split(/[\\/]/).pop()?.replace(/\.ts$/, '') ?? 'vinted-studio'}: ${msg}`)
  process.exit(1)
}

function chromeLocalStorageDirs(): string[] {
  const home = homedir()
  const roots =
    platform() === 'win32'
      ? [join(home, 'AppData/Local/Google/Chrome/User Data')]
      : platform() === 'darwin'
        ? [join(home, 'Library/Application Support/Google/Chrome')]
        : [join(home, '.config/google-chrome')]
  const out: string[] = []
  for (const root of roots) {
    if (!existsSync(root)) continue
    for (const profile of readdirSync(root)) {
      const dir = join(root, profile, 'Local Storage/leveldb')
      if (existsSync(dir)) out.push(dir)
    }
  }
  return out
}

/**
 * Kandydaci na token z localStorage Chrome (klucz `vinted-studio-sync-token`, 64 znaki),
 * od najnowszego pliku; wpisy z originem produkcji przed innymi (np. lokalnym dev serwerem).
 */
function chromeTokenCandidates(): string[] {
  const key = Buffer.from('vinted-studio-sync-token')
  const host = new URL(BASE).host
  const found: { token: string; mtime: number; origin: boolean }[] = []
  for (const dir of chromeLocalStorageDirs()) {
    for (const f of readdirSync(dir)) {
      if (!/\.(ldb|log)$/.test(f)) continue
      const path = join(dir, f)
      let buf: Buffer
      let mtime: number
      try {
        buf = readFileSync(path)
        mtime = statSync(path).mtimeMs
      } catch {
        continue // plik zablokowany albo właśnie skompaktowany przez działającego Chrome
      }
      for (let i = buf.indexOf(key); i >= 0; i = buf.indexOf(key, i + 1)) {
        const m = /[A-Za-z0-9_-]{64}/.exec(buf.subarray(i + key.length, i + key.length + 120).toString('latin1'))
        const origin = buf.subarray(Math.max(0, i - 80), i).toString('latin1').includes(host)
        if (m) found.push({ token: m[0], mtime, origin })
      }
    }
  }
  found.sort((a, b) => Number(b.origin) - Number(a.origin) || b.mtime - a.mtime)
  return [...new Set(found.map((c) => c.token))]
}

/** Czy serwer przyjmuje token (pusty sync z kursorem „na końcu” — prawie zerowa odpowiedź). */
async function accepted(t: string): Promise<boolean> {
  const res = await fetch(`${BASE}/api/sync`, {
    method: 'POST',
    headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
    body: JSON.stringify({ cursor: Number.MAX_SAFE_INTEGER }),
  }).catch(() => fail(`brak połączenia z ${BASE}`))
  if (res.status === 401) return false
  if (!res.ok) fail(`serwer odpowiedział HTTP ${res.status} przy sprawdzaniu tokenu, spróbuj za chwilę`)
  return true
}

let cachedToken: string | undefined

/** Token ustalany RAZ na uruchomienie (czytanie Chrome jest kosztowne). */
export async function token(): Promise<string> {
  if (cachedToken) return cachedToken
  const fromEnv = process.env.VINTED_STUDIO_TOKEN?.trim()
  const file = join(homedir(), '.vinted-studio', 'token')
  if (fromEnv) cachedToken = fromEnv
  else if (existsSync(file)) cachedToken = readFileSync(file, 'utf8').trim()
  else {
    for (const t of chromeTokenCandidates()) {
      if (await accepted(t)) {
        cachedToken = t
        break
      }
    }
  }
  return (
    cachedToken ??
    fail('brak tokenu: ustaw VINTED_STUDIO_TOKEN albo otwórz Vinted Studio w Chrome na tym komputerze')
  )
}

export interface Row<T> {
  id: string
  deleted: 0 | 1
  updatedAt: number
  data: T
}
export type Pull = Partial<Record<'products' | 'designs' | 'sales', Row<unknown>[]>>

export async function sync(body: unknown): Promise<{ cursor: number; pull: Pull }> {
  const res = await fetch(`${BASE}/api/sync`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (res.status === 401) fail('token odrzucony (401)')
  if (!res.ok) fail(`sync HTTP ${res.status}`)
  return (await res.json()) as { cursor: number; pull: Pull }
}

export const live = <T>(rows: Row<unknown>[] | undefined): T[] =>
  (rows ?? []).filter((r) => !r.deleted && r.data).map((r) => r.data as T)

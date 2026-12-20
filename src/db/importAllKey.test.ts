import { beforeEach, describe, it, expect } from 'vitest'
import { db, DEFAULT_SETTINGS, exportAll, importAll } from './db'

beforeEach(async () => {
  await Promise.all([db.settings.clear(), db.outbox.clear()])
})

async function backupWithKey(key: string) {
  const dump = await exportAll()
  return { ...dump, settings: { ...dump.settings, geminiApiKey: key } }
}

describe('importAll and the Gemini API key', () => {
  it("keeps the device's own key when the backup carries another one", async () => {
    await db.settings.put({ ...DEFAULT_SETTINGS, geminiApiKey: 'device-key' })
    await importAll(await backupWithKey('someone-elses-key'))
    expect((await db.settings.get('app'))?.geminiApiKey).toBe('device-key')
  })

  it('takes the key from the backup on a device that has none', async () => {
    await db.settings.put({ ...DEFAULT_SETTINGS, geminiApiKey: '' })
    await importAll(await backupWithKey('restored-key'))
    expect((await db.settings.get('app'))?.geminiApiKey).toBe('restored-key')
  })
})

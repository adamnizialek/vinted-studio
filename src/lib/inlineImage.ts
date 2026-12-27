import { db } from '@/db/db'
import type { ID } from '@/db/types'
import type { InlineImage } from './gemini'
import { blobToBase64, getImageBlob } from './images'

/** Stored image → inline base64 input for Gemini; undefined when the record or its blob is gone. */
export async function toInline(imageId: ID): Promise<InlineImage | undefined> {
  const rec = await db.images.get(imageId)
  if (!rec) return undefined
  const blob = await getImageBlob(imageId)
  if (!blob) return undefined
  return { mime: rec.mime, base64: await blobToBase64(blob) }
}

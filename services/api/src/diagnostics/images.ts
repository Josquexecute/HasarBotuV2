import { createHash } from 'node:crypto'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import type { Queryable } from '../db/executor.js'

const imageLimit = 180000
const organizationLimit = 24*1024*1024
const totalLimit = 256*1024*1024
const signature = Buffer.from([137,80,78,71,13,10,26,10])

export async function sanitizeDiagnosticImage(value: string): Promise<Buffer | null> {
  if (value.length > 240000 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)) return null
  const payload = Buffer.from(value,'base64')
  if (payload.length < 33 || payload.length > imageLimit || !payload.subarray(0,8).equals(signature)
    || payload.readUInt32BE(8) !== 13 || payload.toString('ascii',12,16) !== 'IHDR') return null
  const width = payload.readUInt32BE(16),height = payload.readUInt32BE(20)
  if (!width || !height || width > 640 || height > 480) return null
  try {
    // Keep only pixel-critical chunks before decoding. Ancillary PNG metadata can contain compressed text and profiles.
    const chunks: Buffer[] = [signature]
    let offset = signature.length
    let end = false
    let pixels = false
    let palette = false
    let transparency = false
    while (offset+12 <= payload.length) {
      const next = offset+12+payload.readUInt32BE(offset)
      if (next > payload.length) return null
      const type = payload.toString('ascii',offset+4,offset+8)
      if (type === 'IHDR' && offset !== signature.length) return null
      if (type === 'PLTE') {
        if (palette || pixels || next-offset > 780) return null
        palette = true
      }
      if (type === 'tRNS') {
        if (transparency || pixels || next-offset > 268) return null
        transparency = true
      }
      if (type === 'IDAT') pixels = true
      if (type === 'IEND' && (!pixels || next-offset !== 12)) return null
      if (['IHDR','PLTE','tRNS','IDAT','IEND'].includes(type)) chunks.push(payload.subarray(offset,next))
      else if ((payload[offset+4]! & 0x20) === 0) return null
      offset = next
      if (type === 'IEND') { end = true; break }
    }
    if (!end || offset !== payload.length) return null
    const image = await loadImage(Buffer.concat(chunks))
    if (image.width !== width || image.height !== height) return null
    const canvas = createCanvas(width,height)
    canvas.getContext('2d').drawImage(image,0,0)
    const png = await canvas.encode('png')
    return png.length <= imageLimit ? png : null
  } catch { return null }
}

export async function storeDiagnosticImage(db: Queryable, organization: string, report: string, png: Buffer) {
  // Serialize the global disk budget across API workers without locking office business records.
  await db.query('SELECT pg_advisory_xact_lock(194608331,1)')
  await db.query('DELETE FROM diagnostic_images WHERE organization_id=$1 AND expires_at <= now()',[organization])
  const digest = createHash('sha256').update(png).digest('hex')
  const result = await db.query(`WITH allowance AS (
    SELECT COALESCE(sum(octet_length(png)) FILTER (WHERE organization_id=$1),0) AS organization_total,
      COALESCE(sum(octet_length(png)),0) AS global_total FROM diagnostic_images
  ), stored AS (
    INSERT INTO diagnostic_images (organization_id,digest,png)
    SELECT $1,$2,$3 FROM allowance WHERE organization_total+octet_length($3::bytea)<=$4
      AND global_total+octet_length($3::bytea)<=$6
    ON CONFLICT DO NOTHING RETURNING digest
  )
  INSERT INTO diagnostic_image_links (organization_id,report_id,digest)
  SELECT $1,$5,$2 WHERE EXISTS (SELECT 1 FROM stored) OR EXISTS (
    SELECT 1 FROM diagnostic_images WHERE organization_id=$1 AND digest=$2
  ) RETURNING digest`,[organization,digest,png,organizationLimit,report,totalLimit])
  return Boolean(result.rowCount)
}

export type LeadFeedCursor = {
  createdAt: string
  id: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function encodeLeadFeedCursor(cursor: LeadFeedCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url')
}

export function decodeLeadFeedCursor(raw: string | null): LeadFeedCursor | null {
  if (!raw || raw.length > 500) return null
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<LeadFeedCursor>
    if (
      typeof value.createdAt !== 'string' ||
      !Number.isFinite(Date.parse(value.createdAt)) ||
      typeof value.id !== 'string' ||
      !UUID.test(value.id)
    ) return null
    return { createdAt: value.createdAt, id: value.id }
  } catch {
    return null
  }
}

export function leadFeedLimit(raw: string | null): number {
  if (!raw) return 50
  const parsed = Number(raw)
  if (!Number.isInteger(parsed)) return 50
  return Math.max(1, Math.min(parsed, 100))
}

export function validFeedSince(raw: string | null): string | null {
  if (!raw || raw.length > 100 || !Number.isFinite(Date.parse(raw))) return null
  return raw
}

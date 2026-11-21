import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Verifying a webhook from the mail provider.
 *
 * Resend signs with Svix: the signed content is `${id}.${timestamp}.${body}`,
 * the key is the base64 part of the `whsec_...` secret, the algorithm is
 * HMAC-SHA256, and the header carries one or more space-separated
 * `v1,<base64 signature>` entries. Written out here rather than pulled in as a
 * dependency because it is twenty lines and this repository talks to Resend
 * with fetch everywhere else.
 *
 * The raw body must be the bytes received: re-serialising parsed JSON changes
 * them and the signature no longer matches.
 */

const TOLERANCE_SECONDS = 5 * 60

export function verifySvixSignature(
  secret: string | undefined,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  rawBody: string,
  nowMs: number = Date.now(),
): boolean {
  if (!secret || !headers.id || !headers.timestamp || !headers.signature) return false
  const seconds = Number(headers.timestamp)
  // A replayed delivery is refused as well as a forged one.
  if (!Number.isFinite(seconds) || Math.abs(nowMs / 1000 - seconds) > TOLERANCE_SECONDS) return false

  let key: Buffer
  try {
    key = Buffer.from(secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret, 'base64')
  } catch {
    return false
  }
  if (!key.length) return false
  const expected = createHmac('sha256', key).update(`${headers.id}.${headers.timestamp}.${rawBody}`).digest()

  return headers.signature.split(' ').some((entry) => {
    const [version, value] = entry.split(',')
    if (version !== 'v1' || !value) return false
    const presented = Buffer.from(value, 'base64')
    return presented.length === expected.length && timingSafeEqual(presented, expected)
  })
}

/** What a provider event means to us, or null when it means nothing. */
export function deliveryEvent(payload: unknown): { provider_id: string; kind: 'delivered' | 'bounced' | 'complained' } | null {
  const body = (payload && typeof payload === 'object' ? payload : {}) as { type?: unknown; data?: { email_id?: unknown; bounce?: { type?: unknown } } }
  const providerId = body.data?.email_id
  if (typeof providerId !== 'string' || !providerId) return null
  if (body.type === 'email.delivered') return { provider_id: providerId, kind: 'delivered' }
  if (body.type === 'email.complained') return { provider_id: providerId, kind: 'complained' }
  // Only a permanent bounce ends contact. A temporary one (a full mailbox) is
  // the provider's to retry and says nothing about the address.
  if (body.type === 'email.bounced' && body.data?.bounce?.type !== 'Temporary') return { provider_id: providerId, kind: 'bounced' }
  return null
}

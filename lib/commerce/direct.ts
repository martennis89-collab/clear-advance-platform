import { createHmac, timingSafeEqual } from 'node:crypto'
import { currencyExponent } from '@/lib/commerce/stripe'

/**
 * A shop reporting its own orders.
 *
 * Stripe webhooks only carry card payments. A Bulgarian bookshop takes cash on
 * delivery and bank transfer as well, and those are the same commercial fact:
 * money changed hands for a book. Ingesting only the Stripe subset would teach
 * Meta that one payment method converts and the others do not, which is a worse
 * outcome than sending nothing.
 *
 * So the merchant's own backend - which is the only thing that knows an order is
 * genuinely paid, whatever the method - posts the fact here.
 *
 * Identifiers must arrive already SHA-256 hashed. That is not a convenience: it
 * means raw customer email and phone never cross the wire into this platform and
 * cannot be sitting in its database, and it can be proved by inspection rather
 * than promised.
 */

const HASHED_FIELDS = ['em', 'ph', 'fn', 'ln', 'ct', 'st', 'zp', 'country', 'db', 'ge', 'external_id']
const PASSTHROUGH_FIELDS = ['fbp', 'fbc']
const SHA256 = /^[a-f0-9]{64}$/
const TOLERANCE_SECONDS = 300

/**
 * `x-ca-signature: t=<unix>,v1=<hex>` over `${t}.${body}`, mirroring Stripe's
 * scheme so a shop that already integrates one has nothing new to learn. The
 * timestamp is inside the signed string, so it cannot be edited to replay an
 * old body.
 */
export function verifyDirectSignature(
  raw: string,
  header: string,
  secret: string,
  now = Date.now(),
): void {
  const parts = Object.fromEntries(
    header.split(',').map((piece) => {
      const [key, ...rest] = piece.trim().split('=')
      return [key, rest.join('=')]
    }),
  )
  const timestamp = Number(parts.t)
  const provided = parts.v1 ?? ''
  if (!Number.isFinite(timestamp) || !/^[a-f0-9]{64}$/.test(provided)) {
    throw new Error('invalid_signature')
  }

  const seconds = Math.floor(now / 1000)
  if (timestamp < seconds - TOLERANCE_SECONDS || timestamp > seconds + 30) {
    throw new Error('invalid_signature')
  }

  const expected = createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest()
  const given = Buffer.from(provided, 'hex')
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    throw new Error('invalid_signature')
  }
}

function text(value: unknown, field: string, max = 255): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    throw new Error(`invalid_${field}`)
  }
  return value.trim()
}

export function directOrder(
  body: unknown,
  consentNoticeVerified: boolean,
  connectionLivemode: boolean,
) {
  if (!body || typeof body !== 'object') throw new Error('invalid_body')
  const payload = body as Record<string, unknown>

  const orderId = text(payload.order_id, 'order_id')
  // The shop's own order id is the deduplication key Meta sees, so a shop that
  // still reports Purchase itself collapses into one conversion rather than two.
  const eventId = payload.event_id === undefined ? orderId : text(payload.event_id, 'event_id')

  const amount = payload.amount_minor
  if (!Number.isSafeInteger(amount) || (amount as number) <= 0 || (amount as number) > 1e12) {
    throw new Error('invalid_amount')
  }

  const currency = text(payload.currency, 'currency', 3).toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('invalid_currency')
  const exponent = currencyExponent(currency)

  const occurredAt = new Date(text(payload.occurred_at, 'occurred_at', 40))
  if (Number.isNaN(occurredAt.getTime())) throw new Error('invalid_occurred_at')

  if (typeof payload.consent_marketing !== 'boolean') throw new Error('invalid_consent')
  if (payload.livemode !== undefined && typeof payload.livemode !== 'boolean') {
    throw new Error('invalid_livemode')
  }
  // A test order arriving on a live connection is a configuration mistake, and
  // silently accepting it would put a rehearsal into real conversion data.
  const livemode = payload.livemode === undefined ? connectionLivemode : payload.livemode
  if (livemode !== connectionLivemode) throw new Error('livemode_mismatch')

  const consent = consentNoticeVerified && payload.consent_marketing === true

  const match: Record<string, string> = {}
  if (consent && payload.user_data && typeof payload.user_data === 'object') {
    const given = payload.user_data as Record<string, unknown>
    for (const field of HASHED_FIELDS) {
      const value = given[field]
      if (value === undefined || value === null) continue
      if (typeof value !== 'string' || !SHA256.test(value.toLowerCase())) {
        // Refused rather than hashed for them: accepting a raw value here would
        // put a customer's email in this database, which is the one thing this
        // contract exists to prevent.
        throw new Error(`unhashed_${field}`)
      }
      match[field] = value.toLowerCase()
    }
    for (const field of PASSTHROUGH_FIELDS) {
      const value = given[field]
      if (typeof value === 'string' && value.length > 0 && value.length <= 255) {
        match[field] = value
      }
    }
  }

  return {
    provider_event_id: eventId,
    provider_order_id: orderId,
    amount_minor: amount as number,
    currency,
    currency_exponent: exponent,
    occurred_at: occurredAt.toISOString(),
    consent_marketing: consent,
    match_data: match,
    livemode,
  }
}

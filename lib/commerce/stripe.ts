import Stripe from 'stripe'
import { createHash } from 'node:crypto'

const stripe = new Stripe('webhook-verification-only')
export function verifyStripeEvent(raw: string, signature: string, secret: string, now = Date.now()): Stripe.Event {
  const event = stripe.webhooks.constructEvent(raw, signature, secret, 300, undefined, now)
  // Stripe's SDK rejects old timestamps; reject future signatures too.
  const timestamp = Number(signature.split(',').find(part => part.startsWith('t='))?.slice(2))
  if (!Number.isFinite(timestamp) || timestamp > Math.floor(now / 1000) + 30) throw new Error('invalid_signature')
  return event
}

export function currencyExponent(currency: string): number {
  if (!(Intl.supportedValuesOf('currency') as string[]).includes(currency)) throw new Error('unsupported_currency')
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits!
}

function hash(value: string | null | undefined): string | undefined {
  const normalized = value?.trim().toLowerCase()
  return normalized ? createHash('sha256').update(normalized).digest('hex') : undefined
}

/** Only paid, one-time Checkout sessions. Payment Links use the same contract. */
export function stripeOrder(event: Stripe.Event, consentNoticeVerified: boolean) {
  if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) return null
  const session = event.data.object as Stripe.Checkout.Session
  if (session.object !== 'checkout.session' || session.mode !== 'payment' || session.payment_status !== 'paid') return null
  if (!/^evt_[A-Za-z0-9]+$/.test(event.id) || !Number.isSafeInteger(event.created) || event.created <= 0) throw new Error('invalid_event')
  const orderId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
  if (!orderId || !/^pi_[A-Za-z0-9]+$/.test(orderId)) throw new Error('missing_payment_identity')
  if (!Number.isSafeInteger(session.amount_total) || session.amount_total! <= 0 || session.amount_total! > 1e12) throw new Error('invalid_amount')
  const currency = session.currency?.toUpperCase() ?? ''
  const exponent = currencyExponent(currency)
  // Stripe represents ISK and UGX with two API decimals despite their ISO exponent.
  const stripeExponent = ['ISK', 'UGX'].includes(currency) ? 2 : exponent
  const amount = session.amount_total! / 10 ** (stripeExponent - exponent)
  if (!Number.isSafeInteger(amount)) throw new Error('invalid_currency_amount')
  const consent = consentNoticeVerified && session.consent?.promotions === 'opt_in'
  const customer = session.customer_details
  const match: Record<string, string> = {}
  if (consent) {
    const add = (key: string, value: string | null | undefined) => { const digest = hash(value); if (digest) match[key] = digest }
    add('em', customer?.email ?? session.customer_email)
    if (customer?.phone && /^\+[1-9]\d{6,14}$/.test(customer.phone.replace(/[\s()-]/g, ''))) add('ph', customer.phone.replace(/\D/g, ''))
    const names = customer?.name?.trim().split(/\s+/) ?? []
    add('fn', names[0]); if (names.length > 1) add('ln', names.at(-1))
    add('ct', customer?.address?.city?.replace(/[\s\p{P}]/gu, ''))
    add('st', customer?.address?.state?.replace(/[\s\p{P}]/gu, ''))
    add('zp', customer?.address?.postal_code?.replace(/[\s-]/g, ''))
    add('country', customer?.address?.country)
    add('external_id', typeof session.customer === 'string' ? session.customer : session.customer?.id)
  }
  return {
    provider_event_id: event.id, provider_order_id: orderId, amount_minor: amount,
    currency, currency_exponent: exponent, occurred_at: new Date(event.created * 1000).toISOString(),
    consent_marketing: consent, match_data: match, livemode: event.livemode,
  }
}

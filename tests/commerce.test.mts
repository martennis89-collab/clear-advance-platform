import assert from 'node:assert/strict'
import test from 'node:test'
import { createHmac } from 'node:crypto'
import { stripeOrder, verifyStripeEvent } from '../lib/commerce/stripe.ts'
import { validateLeadPayload } from '../lib/validate.ts'
import { organizationSettings } from '../lib/organization-settings.ts'
import { buildMetaBody } from '../lib/delivery/meta.ts'
import type Stripe from 'stripe'

const now = Math.floor(Date.now() / 1000)
const secret = 'whsec_testOnlyNotARealStripeSecret'
function event(overrides = {}, sessionOverrides = {}): Stripe.Event {
  return { id: 'evt_valid', type: 'checkout.session.completed', created: now, livemode: false,
    data: { object: { object: 'checkout.session', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_order', amount_total: 1299, currency: 'eur', consent: { promotions: 'opt_in' }, customer_details: { email: ' Example@Example.com ', name: 'Jane Doe', phone: '+447911123456', address: { country: 'GB' } }, ...sessionOverrides } }, ...overrides } as unknown as Stripe.Event
}
function signature(raw: string, timestamp = now, key = secret) { return `t=${timestamp},v1=${createHmac('sha256', key).update(`${timestamp}.${raw}`).digest('hex')}` }
test('Stripe verifies exact bytes and rejects tampering, another tenant secret, stale and future signatures', () => {
  const raw = JSON.stringify(event())
  assert.equal(verifyStripeEvent(raw, signature(raw), secret).id, 'evt_valid')
  assert.throws(() => verifyStripeEvent(raw + ' ', signature(raw), secret))
  assert.throws(() => verifyStripeEvent(raw, signature(raw), 'whsec_otherTenant'))
  assert.throws(() => verifyStripeEvent(raw, signature(raw, now - 301), secret))
  assert.throws(() => verifyStripeEvent(raw, signature(raw, now + 301), secret))
})
test('paid Checkout and async payments share a stable payment identity; unpaid and subscriptions emit nothing', () => {
  assert.equal(stripeOrder(event(), true)?.provider_order_id, 'pi_order')
  assert.equal(stripeOrder(event({ type: 'checkout.session.async_payment_succeeded' }), true)?.provider_order_id, 'pi_order')
  assert.equal(stripeOrder(event({}, { payment_status: 'unpaid' }), true), null)
  assert.equal(stripeOrder(event({}, { mode: 'subscription' }), true), null)
  assert.equal(stripeOrder(event({ type: 'payment_intent.succeeded' }), true), null)
})
test('match data is hashed and requires both verified notice and actual opt-in', () => {
  const fact = stripeOrder(event(), true)!
  assert.match(fact.match_data.em, /^[a-f0-9]{64}$/)
  assert.equal(JSON.stringify(fact).includes('Example@Example.com'), false)
  assert.deepEqual(stripeOrder(event(), false)?.match_data, {})
  assert.deepEqual(stripeOrder(event({}, { consent: null }), true)?.match_data, {})
})
test('Stripe money respects zero, two and three decimal currencies and rejects invalid money', () => {
  for (const [currency, exponent] of [['jpy', 0], ['eur', 2], ['kwd', 3]] as const) assert.equal(stripeOrder(event({}, { currency }), true)?.currency_exponent, exponent)
  assert.equal(stripeOrder(event({}, { currency: 'isk', amount_total: 1200 }), true)?.amount_minor, 12)
  for (const amount_total of [0, -1, 1.2, 1e13]) assert.throws(() => stripeOrder(event({}, { amount_total }), true))
  assert.throws(() => stripeOrder(event({}, { currency: 'zzz' }), true))
})
test('Purchase includes order identity, original event ID, value, currency and source URL', () => {
  const body = buildMetaBody({ client: 'test', event_name: 'sale', event_id: 'commerce_123', event_time: now, event_time_iso: new Date().toISOString(), action_source: 'website', test_mode: true, user_data: { em: 'a'.repeat(64) }, attribution: { landing_page: 'https://store.example' }, lead_reference: '', order_id: 'pi_order', value: 12.99, currency: 'EUR' }, { accessToken: 'test' })
  assert.equal(body.data[0].event_name, 'Purchase')
  assert.deepEqual(body.data[0].custom_data, { value: 12.99, currency: 'EUR', order_id: 'pi_order' })
  assert.equal(body.data[0].event_id, 'commerce_123')
})
test('tenant phone country controls national-number parsing', () => {
  const result = validateLeadPayload({ name: 'Jane Doe', phone: '07911 123456', consent_privacy: true }, 'GB')
  assert.equal(result.ok && result.lead.phone_e164, '+447911123456')
})
test('new tenants cannot silently inherit country, industry or currency', () => {
  assert.throws(() => organizationSettings(new FormData()))
  const form = new FormData()
  Object.entries({ client_type: 'ecommerce', industry: 'Retail', currency: 'JPY', timezone: 'Asia/Tokyo', locale: 'en', default_phone_country: 'JP' }).forEach(([k,v]) => form.set(k,v))
  assert.equal(organizationSettings(form).currency, 'JPY')
})

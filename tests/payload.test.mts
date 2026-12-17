import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { buildPayload } from '../lib/delivery/payload.ts'

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

const lead = {
  name: 'Мария Иванова Петрова',
  phone_e164: '+359888112233',
  email: '  Maria.Test@Example.BG ',
  landing_page: 'https://diamondclinic.bg/invisalign',
  utm_source: 'facebook',
  utm_campaign: 'invisalign_sliven',
  utm_medium: 'paid',
  fbp: 'fb.1.1700000000.1234567890',
  fbc: 'fb.1.1700000000.IwAR-test',
  fbclid: 'IwAR-test',
  gclid: 'gclid-test',
  gbraid: 'gbraid-test',
} as never

function event(overrides: Record<string, unknown> = {}) {
  return {
    event_name: 'lead_created',
    event_id: 'ld-123',
    occurred_at: '2026-09-05T10:00:00.000Z',
    value_minor: null,
    currency: null,
    lead_id: 'lead-uuid',
    ...overrides,
  } as never
}

test('personal data is hashed the way Meta and Google specify', () => {
  const payload = buildPayload({
    event: event(),
    lead,
    organizationSlug: 'kamborlieva',
    testMode: false,
  })

  // Phone: digits only, no leading plus.
  assert.equal(payload.user_data.ph, sha256('359888112233'))
  // Email: trimmed and lowercased.
  assert.equal(payload.user_data.em, sha256('maria.test@example.bg'))
  // The middle patronymic is omitted; first and family names are separate.
  assert.equal(payload.user_data.fn, sha256('мария'))
  assert.equal(payload.user_data.ln, sha256('петрова'))
})

test('no raw patient detail reaches the container', () => {
  const serialised = JSON.stringify(
    buildPayload({ event: event(), lead, organizationSlug: 'kamborlieva', testMode: false }),
  )

  assert.ok(!serialised.includes('359888112233'), 'phone leaked')
  assert.ok(!serialised.includes('Maria.Test@Example.BG'), 'email leaked')
  assert.ok(!serialised.includes('maria.test@example.bg'), 'email leaked lowercased')
  assert.ok(!serialised.includes('Мария'), 'name leaked')
})

test('advertising identifiers are passed through untouched', () => {
  const payload = buildPayload({
    event: event(),
    lead,
    organizationSlug: 'kamborlieva',
    testMode: false,
  })

  // Opaque identifiers matched literally by the platforms - hashing them would
  // make them useless.
  assert.equal(payload.user_data.fbp, 'fb.1.1700000000.1234567890')
  assert.equal(payload.user_data.fbc, 'fb.1.1700000000.IwAR-test')
  assert.equal(payload.attribution.gclid, 'gclid-test')
  assert.equal(payload.attribution.gbraid, 'gbraid-test')
  assert.equal(payload.attribution.utm_campaign, 'invisalign_sliven')
})

test('only a sale carries money, and in major units', () => {
  const withoutValue = buildPayload({
    event: event(),
    lead,
    organizationSlug: 'kamborlieva',
    testMode: false,
  })
  assert.equal(withoutValue.value, undefined)
  assert.equal(withoutValue.currency, undefined)

  const sale = buildPayload({
    event: event({ event_name: 'sale', value_minor: 400000, currency: 'EUR' }),
    lead,
    organizationSlug: 'kamborlieva',
    testMode: false,
  })
  // Stored as 400000 minor units; sent as 4000 because that is the wire format
  // both platforms expect.
  assert.equal(sale.value, 4000)
  assert.equal(sale.currency, 'EUR')
})

test('action_source distinguishes the browser from the clinic', () => {
  const browser = buildPayload({
    event: event(),
    lead,
    organizationSlug: 'kamborlieva',
    testMode: false,
  })
  assert.equal(browser.action_source, 'website')

  for (const name of ['lead_qualified', 'appointment_booked', 'appointment_attended', 'sale']) {
    const crm = buildPayload({
      event: event({ event_name: name }),
      lead,
      organizationSlug: 'kamborlieva',
      testMode: false,
    })
    assert.equal(crm.action_source, 'system_generated', name)
  }
})

test('the deduplication key and event time survive intact', () => {
  const payload = buildPayload({
    event: event(),
    lead,
    organizationSlug: 'kamborlieva',
    testMode: true,
  })

  // Shared with the landing page's browser pixel so Meta collapses the two.
  assert.equal(payload.event_id, 'ld-123')
  assert.equal(payload.event_time, Math.floor(Date.parse('2026-09-05T10:00:00.000Z') / 1000))
  assert.equal(payload.test_mode, true)
  assert.equal(payload.client, 'kamborlieva')
})

test('missing optional data simply omits the field', () => {
  const sparse = buildPayload({
    event: event(),
    lead: { name: 'Иван', phone_e164: '+359888000000' } as never,
    organizationSlug: 'kamborlieva',
    testMode: false,
  })

  assert.equal(sparse.user_data.em, undefined)
  assert.equal(sparse.user_data.fbp, undefined)
  assert.equal(sparse.user_data.ln, undefined)
  assert.deepEqual(sparse.attribution, {})
  assert.ok(sparse.user_data.ph)
})

import { safeSourceUrl, sanitiseAttribution } from '../lib/delivery/payload.ts'

test('safeSourceUrl keeps scheme and host and drops everything after', () => {
  assert.equal(safeSourceUrl('https://Invisalign.Example.TEST/quiz?x=1#y'), 'https://invisalign.example.test/')
  assert.equal(safeSourceUrl('http://localhost:3000/a?b=c'), 'http://localhost:3000/')
  assert.equal(safeSourceUrl('https://user:pw@example.test:8443/p'), 'https://example.test:8443/')
  assert.equal(safeSourceUrl('  https://example.test/p  '), 'https://example.test/')
  assert.equal(safeSourceUrl('https://пример.bg/път?q=1'), 'https://xn--e1afmkfd.bg/')
  for (const bad of [null, undefined, 42, '', 'javascript:alert(1)', 'data:text/plain,x', 'ftp://example.test', 'file:///etc/passwd', '//example.test/x', 'example.test/x', 'https://', 'https://a b.test/', 'https://example.test/\nSet-Cookie: x', `https://example.test/${'a'.repeat(3000)}`]) {
    assert.equal(safeSourceUrl(bad), null, String(bad))
  }
})

test('the lead payload and the container payload carry only the reduced URL', () => {
  const dirty = { ...(lead as object), landing_page: 'https://diamondclinic.bg/invisalign/result?email=a@b.test#x' } as never
  const built = buildPayload({ event: event() as never, lead: dirty, organizationSlug: 'synthetic', testMode: true })
  assert.equal(built.attribution.landing_page, 'https://diamondclinic.bg/')
  assert.ok(!JSON.stringify(built).includes('email=a@b.test'))

  const noPage = buildPayload({ event: event() as never, lead: { ...(lead as object), landing_page: 'javascript:alert(1)' } as never, organizationSlug: 'synthetic', testMode: true })
  assert.equal('landing_page' in noPage.attribution, false)

  assert.deepEqual(sanitiseAttribution({ utm_source: 'facebook', landing_page: 'https://shop.example.test/cart?token=secret' }), {
    utm_source: 'facebook',
    landing_page: 'https://shop.example.test/',
  })
  assert.deepEqual(sanitiseAttribution({ landing_page: 'nonsense', fbclid: 'x' }), { fbclid: 'x' })
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { encryptSecret, decryptSecret, secretHint } from '../lib/crypto.ts'
import {
  buildMetaBody,
  metaAcceptedEvents,
  metaEndpoint,
  metaError,
  metaEventName,
} from '../lib/delivery/meta.ts'
import type { DeliveryPayload } from '../lib/delivery/payload.ts'

process.env.CREDENTIAL_ENCRYPTION_KEY = 'a'.repeat(64)

const TOKEN = 'EAAGm0PX4ZCpsBO7ZBexampletoken1234567890'

test('a stored credential survives the round trip', () => {
  assert.equal(decryptSecret(encryptSecret(TOKEN)), TOKEN)
})

test('the same token encrypts differently every time', () => {
  // A fixed ciphertext would let anyone with read access tell which clients
  // share a token, and would leak that a token had not changed.
  assert.notEqual(encryptSecret(TOKEN), encryptSecret(TOKEN))
})

test('a tampered ciphertext is rejected rather than silently wrong', () => {
  const [iv, tag, ciphertext] = encryptSecret(TOKEN).split(':')
  const flipped = Buffer.from(ciphertext, 'base64')
  flipped[0] ^= 0xff
  assert.throws(() => decryptSecret(`${iv}:${tag}:${flipped.toString('base64')}`))
})

test('the token never appears in the hint an operator sees', () => {
  const hint = secretHint(TOKEN)
  assert.ok(!hint.includes(TOKEN))
  assert.ok(hint.endsWith(TOKEN.slice(-4)))
})

const payload: DeliveryPayload = {
  client: 'kamborlieva',
  event_name: 'sale',
  event_id: 'evt-123',
  event_time: 1788600000,
  event_time_iso: '2026-09-05T10:00:00.000Z',
  action_source: 'system_generated',
  test_mode: false,
  value: 4000,
  currency: 'EUR',
  user_data: {
    em: 'hashed-email',
    ph: 'hashed-phone',
    fn: 'hashed-first-name',
    ln: 'hashed-last-name',
    fbp: 'fb.1.x',
    fbc: 'fb.1.y',
  },
  attribution: { gclid: 'gclid-test' },
  lead_reference: 'lead-1',
}

test('our event names become the ones Meta matches on', () => {
  assert.equal(metaEventName('lead_created'), 'Lead')
  assert.equal(metaEventName('lead_qualified'), 'QualifiedLead')
  assert.equal(metaEventName('appointment_booked'), 'Schedule')
  assert.equal(metaEventName('sale'), 'Purchase')
})

test('attendance keeps a custom name rather than being forced into a standard one', () => {
  // Meta's catalogue was written for e-commerce. Mapping a patient who turned
  // up onto Schedule or Contact would misreport what happened.
  assert.equal(metaEventName('appointment_attended'), 'AppointmentAttended')
})

test('hashed fields are sent as arrays, identifiers as plain strings', () => {
  const body = buildMetaBody(payload, { accessToken: TOKEN })
  const userData = body.data[0].user_data as Record<string, unknown>
  assert.deepEqual(userData.em, ['hashed-email'])
  assert.deepEqual(userData.ph, ['hashed-phone'])
  assert.deepEqual(userData.fn, ['hashed-first-name'])
  assert.deepEqual(userData.ln, ['hashed-last-name'])
  assert.equal(userData.fbp, 'fb.1.x')
  assert.equal(userData.fbc, 'fb.1.y')
})

test('conversion value travels as custom_data', () => {
  const body = buildMetaBody(payload, { accessToken: TOKEN })
  assert.deepEqual(body.data[0].custom_data, { value: 4000, currency: 'EUR' })
})

test('the deduplication id and action source survive', () => {
  const body = buildMetaBody(payload, { accessToken: TOKEN })
  assert.equal(body.data[0].event_id, 'evt-123')
  assert.equal(body.data[0].action_source, 'system_generated')
})

test('a browser event carries its landing page URL', () => {
  const body = buildMetaBody(
    {
      ...payload,
      event_name: 'lead_created',
      action_source: 'website',
      attribution: { landing_page: 'https://invisalign.diamondclinic.bg/' },
    },
    { accessToken: TOKEN },
  )
  assert.equal(
    body.data[0].event_source_url,
    'https://invisalign.diamondclinic.bg/',
  )
})

test('event_source_url never carries a query, fragment, credentials or path', () => {
  const sensitive = [
    'https://invisalign.example.test/quiz/result?email=a%40b.test&answer=synthetic#step-3',
    'https://user:pw@invisalign.example.test/thanks/periodontitis-treatment-maria',
    'https://invisalign.example.test/?fbclid=synthetic&q=private',
    'https://invisalign.example.test#email=a@b.test',
    'https://invisalign.example.test/a/b/c;jsessionid=abc',
  ]
  for (const landing_page of sensitive) {
    const body = buildMetaBody(
      { ...payload, event_name: 'lead_created', action_source: 'website', attribution: { landing_page } },
      { accessToken: TOKEN },
    )
    assert.equal(body.data[0].event_source_url, 'https://invisalign.example.test/', landing_page)
    const wire = JSON.stringify(body.data)
    for (const leak of ['a%40b.test', 'a@b.test', 'answer=', 'fbclid=', 'user:pw', 'periodontitis', 'jsessionid', 'quiz', 'thanks', 'step-3']) {
      assert.ok(!wire.includes(leak), `${leak} leaked from ${landing_page}`)
    }
  }
})

test('an unusable landing page is omitted rather than repaired', () => {
  for (const landing_page of ['javascript:alert(1)', 'data:text/html,x', 'ftp://example.test/', '//example.test/x', 'not a url', '', 'https://', 'https://exa mple.test/']) {
    const body = buildMetaBody(
      { ...payload, event_name: 'lead_created', action_source: 'website', attribution: { landing_page } },
      { accessToken: TOKEN },
    )
    assert.equal('event_source_url' in body.data[0], false, landing_page)
  }
})

test('a CRM-originated event never carries a source URL at all', () => {
  const body = buildMetaBody(
    { ...payload, event_name: 'appointment_attended', action_source: 'system_generated', attribution: { landing_page: 'https://invisalign.example.test/x?y=1' } },
    { accessToken: TOKEN },
  )
  assert.equal('event_source_url' in body.data[0], false)
})

test('the access token travels in the body, never the URL', () => {
  const body = buildMetaBody(payload, { accessToken: TOKEN })
  assert.equal(body.access_token, TOKEN)
  assert.equal(metaEndpoint('123'), 'https://graph.facebook.com/v25.0/123/events')
  assert.ok(!metaEndpoint('123').includes(TOKEN))
  assert.ok(!metaEndpoint('123').includes('access_token'))
})

test('a test event code is sent only when one is given', () => {
  assert.equal('test_event_code' in buildMetaBody(payload, { accessToken: TOKEN }), false)
  assert.equal(
    buildMetaBody(payload, { accessToken: TOKEN, testEventCode: 'TEST123' })
      .test_event_code,
    'TEST123',
  )
})

test("Meta's own rejection reason is kept, not just the status", () => {
  const body = JSON.stringify({ error: { message: 'Invalid parameter: user_data' } })
  assert.match(metaError(400, body), /Invalid parameter: user_data/)
  assert.match(metaError(500, 'not json'), /500/)
})

test("Meta's actionable parameter detail is preferred over its generic message", () => {
  const body = JSON.stringify({
    error: {
      message: 'Invalid parameter',
      code: 100,
      error_subcode: 2804010,
      error_user_title: 'Missing Currency for Purchase Event',
      error_user_msg: 'Your purchase event does not include a currency parameter.',
    },
  })

  const error = metaError(400, body)
  assert.match(error, /Missing Currency for Purchase Event/)
  assert.match(error, /does not include a currency parameter/)
  assert.match(error, /100\/2804010/)
})

test('a Meta success is trusted only when its receipt accepts an event', () => {
  assert.equal(metaAcceptedEvents('{"events_received":1,"fbtrace_id":"trace"}'), 1)
  assert.equal(metaAcceptedEvents('{"events_received":0}'), null)
  assert.equal(metaAcceptedEvents('{}'), null)
  assert.equal(metaAcceptedEvents('not json'), null)
})

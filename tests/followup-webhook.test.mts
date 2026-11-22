import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { deliveryEvent, verifySvixSignature } from '../lib/followups/webhook.ts'

/**
 * The provider's delivery webhook. A bounce or a complaint ends contact with a
 * patient, so the two things worth pinning are that nobody but the provider can
 * report one, and that only a permanent bounce counts as one.
 */

const SECRET = `whsec_${Buffer.from('a-test-signing-key-of-some-length').toString('base64')}`
const NOW = Date.parse('2026-11-23T10:00:00Z')
const sign = (id: string, timestamp: string, body: string, secret = SECRET) =>
  `v1,${createHmac('sha256', Buffer.from(secret.slice('whsec_'.length), 'base64')).update(`${id}.${timestamp}.${body}`).digest('base64')}`

test('a correctly signed, recent delivery is accepted; anything else is refused', () => {
  const body = JSON.stringify({ type: 'email.bounced', data: { email_id: 'abc' } })
  const timestamp = String(NOW / 1000)
  const good = { id: 'msg_1', timestamp, signature: sign('msg_1', timestamp, body) }
  assert.equal(verifySvixSignature(SECRET, good, body, NOW), true)
  // Several signatures in one header (the provider rotating a key): one match is enough.
  assert.equal(verifySvixSignature(SECRET, { ...good, signature: `v1,AAAA ${good.signature}` }, body, NOW), true)

  assert.equal(verifySvixSignature(undefined, good, body, NOW), false, 'no secret configured: refuse everything')
  assert.equal(verifySvixSignature('', good, body, NOW), false)
  assert.equal(verifySvixSignature(SECRET, good, body.replace('abc', 'abd'), NOW), false, 'a changed body')
  assert.equal(verifySvixSignature(SECRET, { ...good, id: 'msg_2' }, body, NOW), false, 'a different id')
  assert.equal(verifySvixSignature(SECRET, { ...good, signature: sign('msg_1', timestamp, body, `whsec_${Buffer.from('another-key').toString('base64')}`) }, body, NOW), false, 'signed with another key')
  assert.equal(verifySvixSignature(SECRET, { ...good, signature: good.signature.replace('v1,', 'v2,') }, body, NOW), false)
  assert.equal(verifySvixSignature(SECRET, { ...good, signature: null }, body, NOW), false)
  assert.equal(verifySvixSignature(SECRET, { id: null, timestamp, signature: good.signature }, body, NOW), false)
  // A genuine delivery replayed an hour later.
  assert.equal(verifySvixSignature(SECRET, good, body, NOW + 60 * 60 * 1000), false)
  assert.equal(verifySvixSignature(SECRET, { ...good, timestamp: 'soon' }, body, NOW), false)
})

test('only a delivery, a complaint or a permanent bounce means anything', () => {
  const event = (type: string, data: Record<string, unknown> = {}) => deliveryEvent({ type, created_at: 'x', data: { email_id: 'em_1', ...data } })
  assert.deepEqual(event('email.delivered'), { provider_id: 'em_1', kind: 'delivered' })
  assert.deepEqual(event('email.complained'), { provider_id: 'em_1', kind: 'complained' })
  assert.deepEqual(event('email.bounced', { bounce: { type: 'Permanent', subType: 'Suppressed' } }), { provider_id: 'em_1', kind: 'bounced' })
  // A full mailbox says nothing about the address: the patient is not suppressed for it.
  assert.equal(event('email.bounced', { bounce: { type: 'Temporary' } }), null)
  for (const type of ['email.sent', 'email.opened', 'email.clicked', 'email.delivery_delayed', 'contact.created', 'email.received']) {
    assert.equal(event(type), null, type)
  }
  assert.equal(deliveryEvent({ type: 'email.bounced', data: {} }), null, 'no message id: nothing to act on')
  assert.equal(deliveryEvent(null), null)
  assert.equal(deliveryEvent('email.bounced'), null)
})

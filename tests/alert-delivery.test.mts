import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import {
  alertEvent,
  alertStateOf,
  applyAlertState,
  fetchAlertState,
  isProblem,
  isSettled,
  supersedes,
  type AlertDeliveryStore,
  type AlertState,
} from '../lib/alert-delivery.ts'
import { alertClinicIfReady, sendBookingAlert, type AlertStore, type LeadForAlert, type OrgForAlert } from '../lib/booking-alert.ts'
import { verifySvixSignature } from '../lib/followups/webhook.ts'

const org: OrgForAlert = { id: 'org-1', slug: 'anton-petev', name: 'Anton Petev Dental Centre', locale: 'bg', booking_alert_email: 'clinic@example.bg' }
const lead: LeadForAlert = { id: 'lead-1', name: 'Мария Иванова', phone_e164: '+359888123456', email: null, qualification: null }

test("the provider's words become ours; a temporary bounce is a delay, not a failure", () => {
  assert.equal(alertStateOf('email.sent'), 'sent')
  assert.equal(alertStateOf('email.delivered'), 'delivered')
  assert.equal(alertStateOf('delivered'), 'delivered') // a message's last_event has no prefix
  assert.equal(alertStateOf('email.delivery_delayed'), 'delayed')
  assert.equal(alertStateOf('email.bounced', 'Permanent'), 'bounced')
  assert.equal(alertStateOf('email.bounced', 'Temporary'), 'delayed')
  assert.equal(alertStateOf('email.complained'), 'complained')
  assert.equal(alertStateOf('email.failed'), 'failed')
  assert.equal(alertStateOf('email.suppressed'), 'failed')
  assert.equal(alertStateOf('email.opened'), 'opened')
  assert.equal(alertStateOf('email.clicked'), 'opened')
  assert.equal(alertStateOf('contact.created'), null)
  assert.equal(alertStateOf(null), null)
})

test('a later report never moves a message backwards', () => {
  assert.equal(supersedes('sent', null), true)
  assert.equal(supersedes('delivered', 'sent'), true)
  assert.equal(supersedes('sent', 'delivered'), false) // events are not ordered
  assert.equal(supersedes('delayed', 'delivered'), false)
  assert.equal(supersedes('delivered', 'delayed'), true)
  assert.equal(supersedes('opened', 'delivered'), true)
  assert.equal(supersedes('bounced', 'sent'), true)
  assert.equal(supersedes('delivered', 'bounced'), false) // a bounce is final
  assert.equal(supersedes('complained', 'delivered'), true)
  assert.equal(supersedes('complained', 'bounced'), true)
  assert.equal(supersedes('delivered', 'delivered'), false)
})

test('what counts as settled and what counts as a problem', () => {
  const settled: AlertState[] = ['delivered', 'opened', 'bounced', 'complained', 'failed']
  for (const s of settled) assert.equal(isSettled(s), true, s)
  for (const s of ['sent', 'delayed'] as AlertState[]) assert.equal(isSettled(s), false, s)
  assert.equal(isSettled(null), false)
  assert.deepEqual((['sent', 'delayed', 'delivered', 'opened', 'bounced', 'complained', 'failed'] as AlertState[]).filter(isProblem), ['bounced', 'complained', 'failed'])
})

test('a webhook body is read as one state change of one message, or ignored', () => {
  assert.deepEqual(alertEvent({ type: 'email.delivered', created_at: '2026-12-09T10:00:05.000Z', data: { email_id: 'em_123', to: ['clinic@example.bg'] } }), { email_id: 'em_123', state: 'delivered', at: '2026-12-09T10:00:05.000Z' })
  assert.deepEqual(alertEvent({ type: 'email.bounced', data: { email_id: 'em_123', bounce: { type: 'Permanent' } } }), { email_id: 'em_123', state: 'bounced', at: null })
  assert.equal(alertEvent({ type: 'email.bounced', data: { email_id: 'em_123', bounce: { type: 'Temporary' } } })?.state, 'delayed')
  assert.equal(alertEvent({ type: 'email.delivered', data: {} }), null) // no message id
  assert.equal(alertEvent({ type: 'domain.updated', data: { email_id: 'em_123' } }), null)
  assert.equal(alertEvent(null), null)
  assert.equal(alertEvent('email.delivered'), null)
})

function memory(rows: Record<string, { lead_id: string; organization_id: string; status: AlertState | null }>) {
  const saved: Array<{ lead: string; org: string; state: AlertState; at: string }> = []
  const store: AlertDeliveryStore = {
    async find(id) { return rows[id] ?? null },
    async save(lead, organization, state, at) { saved.push({ lead, org: organization, state, at }); for (const r of Object.values(rows)) if (r.lead_id === lead) r.status = state },
  }
  return { store, saved }
}

test('an event is applied to the lead that sent that message, and only if it is news', async () => {
  const { store, saved } = memory({ em_1: { lead_id: 'lead-1', organization_id: 'org-1', status: 'sent' } })
  assert.equal(await applyAlertState(store, { email_id: 'em_1', state: 'delivered', at: '2026-12-09T10:00:05.000Z' }, '2026-12-09T10:00:09.000Z'), true)
  assert.deepEqual(saved, [{ lead: 'lead-1', org: 'org-1', state: 'delivered', at: '2026-12-09T10:00:05.000Z' }])
  // the same event again (the provider retries): nothing changes
  assert.equal(await applyAlertState(store, { email_id: 'em_1', state: 'delivered', at: null }, '2026-12-09T10:01:00.000Z'), false)
  // an out-of-order "sent" after "delivered": nothing changes
  assert.equal(await applyAlertState(store, { email_id: 'em_1', state: 'sent', at: null }, '2026-12-09T10:01:00.000Z'), false)
  // a message we never sent as an alert (a new-lead email on the same account): matches nothing
  assert.equal(await applyAlertState(store, { email_id: 'em_other', state: 'bounced', at: null }, '2026-12-09T10:01:00.000Z'), false)
  assert.equal(saved.length, 1)
  // with no time in the event, the moment we recorded it is used
  const second = memory({ em_2: { lead_id: 'lead-2', organization_id: 'org-1', status: null } })
  await applyAlertState(second.store, { email_id: 'em_2', state: 'bounced', at: null }, '2026-12-09T11:00:00.000Z')
  assert.equal(second.saved[0].at, '2026-12-09T11:00:00.000Z')
})

test('asking the provider about a message: its last event, or nothing when it will not say', async () => {
  const calls: string[] = []
  const answering = (status: number, body: unknown) => (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push(`${String(url)} ${(init?.headers as Record<string, string>)?.Authorization}`)
    return new Response(JSON.stringify(body), { status })
  }) as typeof fetch
  assert.equal(await fetchAlertState('01a2573e-87d4-7912-8175-400b71d0a1d5', 're_key', answering(200, { id: 'x', last_event: 'delivered' })), 'delivered')
  assert.equal(calls[0], 'https://api.resend.com/emails/01a2573e-87d4-7912-8175-400b71d0a1d5 Bearer re_key')
  assert.equal(await fetchAlertState('01a2573e-87d4-7912-8175-400b71d0a1d5', 're_key', answering(200, { last_event: 'bounced' })), 'bounced')
  // a sending-only key is refused by the provider: we learn nothing, and that is not an error
  assert.equal(await fetchAlertState('01a2573e-87d4-7912-8175-400b71d0a1d5', 're_key', answering(401, { name: 'restricted_api_key' })), null)
  assert.equal(await fetchAlertState('01a2573e-87d4-7912-8175-400b71d0a1d5', 're_key', (async () => { throw new Error('network') }) as typeof fetch), null)
  assert.equal(await fetchAlertState('01a2573e-87d4-7912-8175-400b71d0a1d5', undefined, answering(200, { last_event: 'delivered' })), null) // no key: no question
  const before = calls.length
  assert.equal(await fetchAlertState('../../domains', 're_key', answering(200, { last_event: 'delivered' })), null) // not a message id: never put in an address
  assert.equal(calls.length, before)
})

test('the send returns the message id and the address, and the alert records them', async () => {
  const env = { ...process.env }
  process.env.RESEND_API_KEY = 're_test'; process.env.NOTIFICATION_FROM_EMAIL = 'Clear Advance <leads@example.com>'; process.env.APP_BASE_URL = 'https://app.example.com'
  const realFetch = globalThis.fetch
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({ id: 'em_abc' }), { status: 200 })) as typeof fetch
    assert.deepEqual(await sendBookingAlert({ organization: org, lead, note: null }), { result: 'sent', email_id: 'em_abc', to: 'clinic@example.bg' })
    // accepted, but the provider's answer carries no id: still sent, just not followable
    globalThis.fetch = (async () => new Response('', { status: 200 })) as typeof fetch
    assert.deepEqual(await sendBookingAlert({ organization: org, lead, note: null }), { result: 'sent', email_id: null, to: 'clinic@example.bg' })
  } finally {
    globalThis.fetch = realFetch
    process.env = env
  }

  const recorded: Array<{ email_id: string | null; to: string }> = []
  let released = 0
  const store: AlertStore = { async claim() { return lead }, async release() { released++ }, async record(_l, _o, sent) { recorded.push(sent) } }
  assert.equal(await alertClinicIfReady({ store, organization: org, leadId: 'lead-1', note: null, send: async () => ({ result: 'sent', email_id: 'em_abc', to: 'clinic@example.bg' }) }), 'sent')
  assert.deepEqual(recorded, [{ email_id: 'em_abc', to: 'clinic@example.bg' }])
  // a send injected the old way (a bare word) still works and records where it went
  assert.equal(await alertClinicIfReady({ store, organization: org, leadId: 'lead-1', note: null, send: async () => 'sent' }), 'sent')
  assert.deepEqual(recorded[1], { email_id: null, to: 'clinic@example.bg' })
  // a failed send records nothing and hands the claim back
  assert.equal(await alertClinicIfReady({ store, organization: org, leadId: 'lead-1', note: null, send: async () => 'failed' }), 'failed')
  assert.equal(recorded.length, 2)
  assert.equal(released, 1)
})

test('a problem recording the delivery never turns a sent alert into a retry', async () => {
  let released = 0
  const store: AlertStore = { async claim() { return lead }, async release() { released++ }, async record() { throw new Error('column missing') } }
  const errors: unknown[] = []
  const realError = console.error
  console.error = (...a: unknown[]) => { errors.push(a) }
  try {
    assert.equal(await alertClinicIfReady({ store, organization: org, leadId: 'lead-1', note: null, send: async () => ({ result: 'sent', email_id: 'em_abc', to: 'clinic@example.bg' }) }), 'sent')
  } finally {
    console.error = realError
  }
  assert.equal(released, 0) // the clinic was mailed once and will not be mailed again
  assert.equal(errors.length, 1)
  assert.equal(JSON.stringify(errors).includes('Мария'), false) // no patient data in the log
})

test('the webhook signature check accepts a signed delivery and refuses a forged or replayed one', () => {
  const secret = `whsec_${Buffer.from('alert-test-secret-0123456789').toString('base64')}`
  const body = JSON.stringify({ type: 'email.delivered', data: { email_id: 'em_abc' } })
  const now = Date.parse('2026-12-09T10:00:00.000Z'), ts = String(now / 1000)
  const sign = (b: string, t: string) => `v1,${createHmac('sha256', Buffer.from('alert-test-secret-0123456789')).update(`msg_1.${t}.${b}`).digest('base64')}`
  assert.equal(verifySvixSignature(secret, { id: 'msg_1', timestamp: ts, signature: sign(body, ts) }, body, now), true)
  assert.equal(verifySvixSignature(secret, { id: 'msg_1', timestamp: ts, signature: sign(body, ts) }, body.replace('em_abc', 'em_xyz'), now), false)
  assert.equal(verifySvixSignature(secret, { id: 'msg_1', timestamp: ts, signature: sign(body, ts) }, body, now + 10 * 60 * 1000), false)
  assert.equal(verifySvixSignature(undefined, { id: 'msg_1', timestamp: ts, signature: sign(body, ts) }, body, now), false) // unconfigured refuses everything
})

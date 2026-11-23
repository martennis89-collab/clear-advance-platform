import assert from 'node:assert/strict'
import test from 'node:test'
import { createLead, type LeadOrganization } from '../lib/leads/create.ts'
import { listSubscribers, stopSubscriber } from '../lib/newsletter/service.ts'
import { newsletterConsent, validateLeadPayload } from '../lib/validate.ts'
import { clinic, database, followupClient, rows, type Clinic } from './followup-harness.mts'

/**
 * From a form to a clinic's list.
 *
 * The newsletter request is its own field with its own evidence. These pin
 * that it is independent of the advertising flag in both directions, that it
 * reaches one clinic only, that it never lifts a stop, and that it can never
 * cost the clinic an enquiry.
 */

type Database = Awaited<ReturnType<typeof database>>

const WORDING = 'А за още по-здрава усмивка? Получавайте веднъж седмично полезни дентални съвети и интересни новини от Клиника Тест директно по имейл. Можете да се отпишете по всяко време.'
const NEWSLETTER = { consent: true, wording: WORDING, wording_version: 'bg-2026-11-22', form: 'test-lp/thanks', url: 'https://clinic.example.test/' }

let n = 0
const enquiry = (o: Record<string, unknown> = {}) => {
  n++
  return { name: 'Мария Тестова', phone: '0888123456', email: `intake${n}@example.test`, consent_privacy: true, consent_marketing: false, event_id: `evt-intake-${n}`, source_system: 'test-lp', source_lead_id: `lead-intake-${n}`, ...o }
}

async function setup(module = true): Promise<{ db: Database; admin: ReturnType<typeof followupClient>; c: Clinic; organization: LeadOrganization }> {
  const db = await database()
  const c = await clinic(db, { module: false })
  // A clinic is born with the module on (migration 0037); "off" is an operator's later choice.
  if (!module) await db.query(`update public.newsletter_settings set enabled = false where organization_id = $1`, [c.id])
  const organization: LeadOrganization = { slug: c.slug, name: 'Клиника Тест', timezone: 'Europe/Sofia', locale: 'bg', default_phone_country: 'BG', client_type: 'lead_generation', notification_email: null, patient_email_from: null, patient_email_reply_to: null }
  return { db, admin: followupClient(db), c, organization }
}
const list = (db: Database, c: Clinic) => listSubscribers(followupClient(db), c.id)

test('a tick is evidence only together with the words it was a tick against', () => {
  assert.deepEqual(newsletterConsent(NEWSLETTER), { wording: WORDING, wording_version: 'bg-2026-11-22', form: 'test-lp/thanks', url: 'https://clinic.example.test/' })
  assert.equal(newsletterConsent({ ...NEWSLETTER, consent: false }), null)
  assert.equal(newsletterConsent({ ...NEWSLETTER, consent: 'true' }), null, 'only a real boolean true')
  assert.equal(newsletterConsent({ ...NEWSLETTER, wording: 'Да' }), null)
  assert.equal(newsletterConsent({ ...NEWSLETTER, wording_version: '' }), null)
  assert.equal(newsletterConsent({ ...NEWSLETTER, form: undefined }), null)
  assert.equal(newsletterConsent(true), null)
  assert.equal(newsletterConsent(undefined), null)
  // No newsletter without an address, and no enquiry refused for lacking one.
  const v = validateLeadPayload({ ...enquiry({ email: undefined }), newsletter: NEWSLETTER })
  assert.ok(v.ok && v.lead.newsletter === null)
})

test('a ticked box makes one subscriber of one clinic, with the exact wording, version, form and time on file', async () => {
  const { db, admin, c, organization } = await setup()
  const other = await setup()
  const body = enquiry({ newsletter: NEWSLETTER })
  const before = Date.now()
  const result = await createLead(admin, { organizationId: c.id, organization, body })
  assert.ok(result.ok && !result.deduplicated)

  const subscribers = await list(db, c)
  assert.deepEqual(subscribers.map((s) => [s.email_normalized, s.status, s.source, s.first_name, s.lead_id]), [[body.email, 'subscribed', 'form', 'Мария', result.leadId]])
  const events = await rows<{ event_type: string; source: string; evidence: string; consent_text_version: string; source_form: string; source_url: string; occurred_at: Date; actor_user_id: string | null }>(
    db, `select event_type, source, evidence, consent_text_version, source_form, source_url, occurred_at, actor_user_id from newsletter_permission_events where organization_id = $1`, [c.id])
  assert.deepEqual(events.map((e) => [e.event_type, e.source, e.evidence, e.consent_text_version, e.source_form, e.source_url, e.actor_user_id]), [['opt_in', 'form', WORDING, 'bg-2026-11-22', 'test-lp/thanks', 'https://clinic.example.test/', null]])
  assert.ok(Math.abs(new Date(events[0].occurred_at).getTime() - before) < 60_000)

  // The advertising flag is what it was, and nothing about the newsletter is on the lead.
  assert.deepEqual(await rows(db, `select consent_marketing, consent_privacy from leads where id = $1`, [result.leadId]), [{ consent_marketing: false, consent_privacy: true }])
  // One lead_created event, as for any enquiry: a newsletter request is not a conversion signal.
  assert.deepEqual(await rows(db, `select event_name from tracking_events where organization_id = $1`, [c.id]), [{ event_name: 'lead_created' }])
  assert.deepEqual(await list(other.db, other.c), [], 'no other clinic gains a subscriber')
})

test('advertising consent is not a newsletter request, and a newsletter request needs no advertising consent', async () => {
  const { db, admin, c, organization } = await setup()
  // Marketing cookies accepted, box not ticked: an enquiry and nothing else.
  const cookies = await createLead(admin, { organizationId: c.id, organization, body: enquiry({ consent_marketing: true, fbp: 'fb.1.1.1' }) })
  assert.ok(cookies.ok && cookies.consentMarketing)
  // Box present but not ticked, or ticked with nothing to show what was agreed to.
  for (const newsletter of [{ ...NEWSLETTER, consent: false }, { consent: true }, 'yes', null]) {
    assert.ok((await createLead(admin, { organizationId: c.id, organization, body: enquiry({ consent_marketing: true, newsletter }) })).ok)
  }
  assert.deepEqual(await list(db, c), [])
  assert.deepEqual(await rows(db, `select count(*)::int as n from leads where organization_id = $1`, [c.id]), [{ n: 5 }], 'every enquiry was kept')

  // Marketing cookies refused, box ticked: a subscriber, and still no advertising identifiers.
  const body = enquiry({ consent_marketing: false, fbp: 'fb.1.2.2', newsletter: NEWSLETTER })
  const asked = await createLead(admin, { organizationId: c.id, organization, body })
  assert.ok(asked.ok && !asked.consentMarketing)
  assert.deepEqual((await list(db, c)).map((s) => s.status), ['subscribed'])
  assert.deepEqual(await rows(db, `select fbp, consent_marketing from leads where id = $1`, [asked.leadId]), [{ fbp: null, consent_marketing: false }])
})

test('the newsletter is never a condition: with the module off, or the list unwritable, the enquiry is still saved', async () => {
  const off = await setup(false)
  const result = await createLead(off.admin, { organizationId: off.c.id, organization: off.organization, body: enquiry({ newsletter: NEWSLETTER }) })
  assert.ok(result.ok)
  assert.deepEqual(await list(off.db, off.c), [], 'a clinic without the module keeps no list')

  // The list cannot be written at all: the enquiry is saved and answered as usual.
  const on = await setup()
  const broken = new Proxy(on.admin, {
    get: (target, key) => (key === 'from' ? (table: string) => { if (table.startsWith('newsletter_')) throw new Error('database unavailable'); return target.from(table) } : Reflect.get(target, key)),
  })
  const logged: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => { logged.push(args) }
  try {
    const saved = await createLead(broken, { organizationId: on.c.id, organization: on.organization, body: enquiry({ newsletter: NEWSLETTER }) })
    assert.ok(saved.ok && !saved.deduplicated)
  } finally {
    console.error = original
  }
  assert.equal(logged.length, 1)
  assert.doesNotMatch(JSON.stringify(logged), /@|Мария|0888/, 'the failure is logged without the person')
})

test('a request made after the enquiry was saved (the thank-you step) is attached to the same lead', async () => {
  const { db, admin, c, organization } = await setup()
  const body = enquiry()
  const first = await createLead(admin, { organizationId: c.id, organization, body })
  assert.ok(first.ok)
  assert.deepEqual(await list(db, c), [])
  // The page posts the same enquiry again, now with the newsletter request.
  const again = await createLead(admin, { organizationId: c.id, organization, body: { ...body, newsletter: NEWSLETTER } })
  assert.ok(again.ok && again.deduplicated && again.leadId === first.leadId)
  assert.deepEqual((await list(db, c)).map((s) => [s.status, s.lead_id]), [['subscribed', first.leadId]])
  assert.deepEqual(await rows(db, `select count(*)::int as n from leads where organization_id = $1`, [c.id]), [{ n: 1 }])
  assert.deepEqual(await rows(db, `select count(*)::int as n from tracking_events where organization_id = $1`, [c.id]), [{ n: 1 }])
})

test('ticking the box does not undo an unsubscribe: the new request is on file and the stop stands', async () => {
  const { db, admin, c, organization } = await setup()
  const body = enquiry({ newsletter: NEWSLETTER })
  await createLead(admin, { organizationId: c.id, organization, body })
  const [person] = await list(db, c)
  await stopSubscriber(admin, c.id, person.id, 'unsubscribed', { userId: null, source: 'subscriber' }, 'unsubscribe_link')

  // Months later the same address fills in another form and ticks the box.
  await createLead(admin, { organizationId: c.id, organization, body: enquiry({ email: body.email, newsletter: NEWSLETTER }) })
  const after = await list(db, c)
  assert.deepEqual(after.map((s) => [s.status, s.suppression, s.permission]), [['unsubscribed', 'unsubscribed', 'opt_in']])
  assert.deepEqual(await rows(db, `select event_type from newsletter_permission_events where subscriber_id = $1 order by created_at`, [person.id]), [{ event_type: 'opt_in' }, { event_type: 'withdrawn' }, { event_type: 'opt_in' }])
  assert.deepEqual(await rows(db, `select count(*)::int as n from newsletter_suppressions where organization_id = $1 and lifted_at is null`, [c.id]), [{ n: 1 }])
})

test('every clinic starts with the module on and nothing that sends: no sending, no sender, nothing verified', async () => {
  const db = await database()
  const c = await clinic(db, { module: false })
  assert.deepEqual(
    await rows(db, `select enabled, sending_enabled, paused, sender_from, sender_verified, approval_policy from newsletter_settings where organization_id = $1`, [c.id]),
    [{ enabled: true, sending_enabled: false, paused: false, sender_from: null, sender_verified: false, approval_policy: 'clinic' }],
  )
  assert.deepEqual(await rows(db, `select sending_paused from newsletter_global`), [{ sending_paused: true }], 'the global stop is not lifted by anything here')
  // A shop has no patients: no row.
  const { rows: shop } = await db.query<{ id: string }>(
    `insert into public.organizations (name, slug, industry, currency, timezone, locale, default_phone_country, client_type) values ('Shop', $1, 'retail', 'EUR', 'Europe/Sofia', 'bg', 'BG', 'ecommerce') returning id`,
    [`shop-${crypto.randomUUID().slice(0, 8)}`],
  )
  assert.deepEqual(await rows(db, `select 1 from newsletter_settings where organization_id = $1`, [shop[0].id]), [])
  // An operator's "off" survives the migration being run again.
  await db.query(`update public.newsletter_settings set enabled = false where organization_id = $1`, [c.id])
  const { readFile } = await import('node:fs/promises')
  await db.exec(await readFile('supabase/migrations/0037_newsletter_default_on.sql', 'utf8'))
  assert.deepEqual(await rows(db, `select enabled from newsletter_settings where organization_id = $1`, [c.id]), [{ enabled: false }])
})

test('historical enquiries are never subscribed by the arrival of this feature', async () => {
  const { db, admin, c, organization } = await setup()
  // Three earlier enquiries, two with marketing cookies accepted.
  for (const consent_marketing of [true, true, false]) await createLead(admin, { organizationId: c.id, organization, body: enquiry({ consent_marketing }) })
  assert.deepEqual(await list(db, c), [])
})

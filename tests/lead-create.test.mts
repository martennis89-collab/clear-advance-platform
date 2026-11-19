import assert from 'node:assert/strict'
import test from 'node:test'
import { createLead, type LeadOrganization } from '../lib/leads/create.ts'
import { commerceDatabase, databaseClient } from './commerce-test-db.mts'

/**
 * The shared lead-creation service, against the real migrations.
 *
 * These pin what the questionnaire route did before the logic moved out of it,
 * so the move - and the second caller it was made for - cannot change what a
 * landing page gets: the same row, the same idempotency, exactly one
 * `lead_created` event however many times a submission is retried.
 */

const ORGANIZATION: LeadOrganization = {
  slug: 'clinic-a',
  name: 'Clinic A',
  timezone: 'Europe/Sofia',
  locale: 'bg',
  default_phone_country: 'BG',
  client_type: 'lead_generation',
  notification_email: null,
  patient_email_from: null,
  patient_email_reply_to: null,
}

async function seed() {
  const db = await commerceDatabase()
  const org = async (slug: string) =>
    (await db.query<{ id: string }>(
      `insert into public.organizations (name, slug, industry, currency, timezone, locale, default_phone_country, client_type)
       values ($1, $1, 'dental', 'EUR', 'Europe/Sofia', 'bg', 'BG', 'lead_generation') returning id`,
      [slug],
    )).rows[0].id
  const a = await org('clinic-a')
  const b = await org('clinic-b')
  return { db, admin: databaseClient(db), a, b }
}

const QUESTIONNAIRE = {
  name: 'Мария Иванова',
  phone: '0888 123 456',
  email: 'maria@example.bg',
  consent_privacy: true,
  consent_marketing: true,
  event_id: 'ld-regression-1',
  landing_page: 'https://invisalign.example.bg/?utm_source=facebook',
  referrer: 'https://l.facebook.com/',
  first_touch: { utm_source: 'facebook', utm_campaign: 'invisalign-adults' },
  last_touch: {
    utm_source: 'facebook',
    utm_medium: 'paid',
    utm_campaign: 'invisalign-adults',
    campaign_id: '1200',
    fbclid: 'IwAR-test',
  },
  fbp: 'fb.1.1700000000.1',
  fbc: 'fb.1.1700000000.IwAR-test',
  qualification: { main_problem: 'Криви зъби', timing: 'В следващите 3 месеца', quiz_score: '9' },
}

test('a questionnaire lead is stored exactly as the route stored it', async () => {
  const { db, admin, a } = await seed()
  const result = await createLead(admin, { organizationId: a, organization: ORGANIZATION, body: QUESTIONNAIRE })
  assert.equal(result.ok, true)
  assert.ok(result.ok && !result.deduplicated && result.consentMarketing)

  const { rows } = await db.query<Record<string, any>>(`select * from public.leads`)
  assert.equal(rows.length, 1)
  const lead = rows[0]
  assert.equal(lead.organization_id, a)
  assert.equal(lead.source, 'landing_page', 'the default source is unchanged for existing pages')
  assert.equal(lead.phone_e164, '+359888123456')
  assert.equal(lead.status, 'new')
  assert.equal(lead.is_test, false)
  assert.equal(lead.utm_source, 'facebook')
  assert.equal(lead.utm_campaign, 'invisalign-adults')
  assert.equal(lead.campaign_id, '1200')
  assert.equal(lead.fbclid, 'IwAR-test')
  assert.equal(lead.fbp, 'fb.1.1700000000.1')
  assert.deepEqual(lead.qualification, QUESTIONNAIRE.qualification)
})

test('without marketing consent the advertising identifiers are dropped, UTMs kept', async () => {
  const { db, admin, a } = await seed()
  await createLead(admin, {
    organizationId: a,
    organization: ORGANIZATION,
    body: { ...QUESTIONNAIRE, consent_marketing: false },
  })
  const lead = (await db.query<Record<string, any>>(`select * from public.leads`)).rows[0]
  assert.equal(lead.fbclid, null)
  assert.equal(lead.fbp, null)
  assert.equal(lead.fbc, null)
  assert.equal(lead.last_touch.fbclid, undefined)
  assert.equal(lead.utm_campaign, 'invisalign-adults')
})

test('a retry with the same event_id returns the first lead and one conversion event', async () => {
  const { db, admin, a } = await seed()
  const first = await createLead(admin, { organizationId: a, organization: ORGANIZATION, body: QUESTIONNAIRE })
  const second = await createLead(admin, { organizationId: a, organization: ORGANIZATION, body: QUESTIONNAIRE })
  assert.ok(first.ok && second.ok)
  assert.equal(second.ok && second.deduplicated, true)
  assert.equal(first.ok && second.ok && first.leadId === second.leadId, true)

  assert.equal((await db.query(`select 1 from public.leads`)).rows.length, 1)
  const events = await db.query<{ event_name: string; event_id: string }>(
    `select event_name, event_id from public.tracking_events`,
  )
  assert.equal(events.rows.length, 1, 'a retried submission must not become a second Lead at Meta')
  assert.equal(events.rows[0].event_name, 'lead_created')
  assert.equal(events.rows[0].event_id, 'ld-regression-1', 'shares the page pixel event id')
})

test('a repeat post merges later answers onto the same lead', async () => {
  const { db, admin, a } = await seed()
  await createLead(admin, { organizationId: a, organization: ORGANIZATION, body: QUESTIONNAIRE })
  await createLead(admin, {
    organizationId: a,
    organization: ORGANIZATION,
    body: { ...QUESTIONNAIRE, qualification: { previous_ortho: 'Не' } },
  })
  const lead = (await db.query<Record<string, any>>(`select qualification from public.leads`)).rows[0]
  assert.deepEqual(lead.qualification, { ...QUESTIONNAIRE.qualification, previous_ortho: 'Не' })
})

test('the same event_id in two organisations is two leads', async () => {
  const { db, admin, a, b } = await seed()
  await createLead(admin, { organizationId: a, organization: ORGANIZATION, body: QUESTIONNAIRE })
  const other = await createLead(admin, {
    organizationId: b,
    organization: { ...ORGANIZATION, slug: 'clinic-b' },
    body: QUESTIONNAIRE,
  })
  assert.equal(other.ok && other.deduplicated, false)
  const rows = (await db.query<{ organization_id: string }>(`select organization_id from public.leads order by created_at`)).rows
  assert.deepEqual(rows.map((r) => r.organization_id).sort(), [a, b].sort())
})

test('an organization_id in the body cannot move the lead', async () => {
  const { db, admin, a, b } = await seed()
  await createLead(admin, {
    organizationId: a,
    organization: ORGANIZATION,
    body: { ...QUESTIONNAIRE, organization_id: b } as never,
  })
  const lead = (await db.query<{ organization_id: string }>(`select organization_id from public.leads`)).rows[0]
  assert.equal(lead.organization_id, a)
})

test('invalid input is refused before anything is written', async () => {
  const { db, admin, a } = await seed()
  const noConsent = await createLead(admin, {
    organizationId: a,
    organization: ORGANIZATION,
    body: { ...QUESTIONNAIRE, consent_privacy: false },
  })
  assert.deepEqual(noConsent, { ok: false, kind: 'invalid_input', field: 'consent_privacy' })
  const badPhone = await createLead(admin, {
    organizationId: a,
    organization: ORGANIZATION,
    body: { ...QUESTIONNAIRE, phone: '123' },
  })
  assert.deepEqual(badPhone, { ok: false, kind: 'invalid_input', field: 'phone' })
  assert.equal((await db.query(`select 1 from public.leads`)).rows.length, 0)
})

test('test mode on the destination marks the lead as test data; forceTest can only add the flag', async () => {
  const { db, admin, a, b } = await seed()
  await db.query(
    `insert into public.integrations (organization_id, provider, meta_pixel_id, meta_capi_token_encrypted, enabled, test_mode) values ($1, 'meta_capi', '123456', 'x', false, true)`,
    [a],
  )
  await createLead(admin, { organizationId: a, organization: ORGANIZATION, body: QUESTIONNAIRE })
  await createLead(admin, {
    organizationId: b,
    organization: { ...ORGANIZATION, slug: 'clinic-b' },
    body: { ...QUESTIONNAIRE, event_id: 'ld-preview' },
    source: 'chatbot',
    forceTest: true,
  })
  const rows = (await db.query<{ organization_id: string; is_test: boolean; source: string }>(
    `select organization_id, is_test, source from public.leads`,
  )).rows
  assert.equal(rows.find((r) => r.organization_id === a)?.is_test, true)
  const preview = rows.find((r) => r.organization_id === b)
  assert.equal(preview?.is_test, true)
  assert.equal(preview?.source, 'chatbot')
})

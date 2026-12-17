/**
 * Prove that another system can report what happened to a lead.
 *
 * Start the application, then run:
 *   npm run verify:outcomes
 *
 * Drives the real endpoint with a real API key: an enquiry arrives, the clinic's
 * software says the patient attended and later paid, and both reach the
 * destination as conversions. Then it does the thing a CRM actually does -- send
 * the same operation twice -- and asserts that produces one sale, not two.
 *
 * Cleans up whether it passes or fails.
 */
import { createServer } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { loadEnv, requireEnv } from './env.mjs'
import { encryptSecret } from '../lib/crypto.ts'

loadEnv()

const baseUrl = (process.env.VERIFY_BASE_URL ?? 'http://127.0.0.1:3100').replace(/\/$/, '')
const admin = createClient(
  requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
  requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
  { auth: { persistSession: false, autoRefreshToken: false } },
)

const stamp = Date.now()
const created = { orgs: [] }
const results = []
const received = []

const check = (name, passed, detail = '') => {
  results.push(passed)
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

const receiver = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    try {
      received.push(JSON.parse(body))
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"events_received":1}')
    } catch {
      res.writeHead(400).end('{}')
    }
  })
})

async function makeClient(label) {
  const { data: org, error } = await admin
    .from('organizations')
    .insert({
      slug: `outcome-${label}-${stamp}`,
      name: `Outcome ${label}`,
      industry: 'dental',
      currency: 'EUR',
      timezone: 'Europe/Sofia',
      client_type: 'lead_generation',
      locale: 'bg',
      default_phone_country: 'BG',
    })
    .select('id')
    .single()
  if (error) throw new Error(`org ${label}: ${error.message}`)
  created.orgs.push(org.id)

  const { error: destError } = await admin.from('integrations').insert({
    organization_id: org.id,
    provider: 'meta_capi',
    meta_pixel_id: '1234567890123456',
    meta_capi_token_encrypted: encryptSecret(`token-${label}-${stamp}`),
    enabled: true,
    test_mode: false,
    // A new integration sends nothing until events are approved (migration 0048).
    approved_events: ['lead_created', 'lead_qualified', 'appointment_booked', 'appointment_attended', 'sale'],
  })
  if (destError) throw new Error(`destination ${label}: ${destError.message}`)

  const key = `ca_sk_${randomBytes(24).toString('base64url')}`
  const { error: keyError } = await admin.from('api_keys').insert({
    organization_id: org.id,
    name: 'Zubite',
    key_prefix: key.slice(0, 12),
    key_hash: createHash('sha256').update(key).digest('hex'),
  })
  if (keyError) throw new Error(`key ${label}: ${keyError.message}`)
  return { orgId: org.id, key }
}

const post = (path, key, body) =>
  fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  })

try {
  await new Promise((r) => receiver.listen(3198, '127.0.0.1', r))
  process.env.META_GRAPH_BASE ??= 'http://127.0.0.1:3198'

  const clinic = await makeClient('a')
  const other = await makeClient('b')

  // ------------------------------------------------- an enquiry arrives
  const leadRes = await post('/api/v1/leads', clinic.key, {
    name: 'Мария Тестова',
    phone: '+359888112233',
    email: 'maria@example.bg',
    consent_privacy: true,
    consent_marketing: true,
    event_id: `outcome-lead-${stamp}`,
  })
  const lead = await leadRes.json()
  check('an enquiry is accepted and returns its id', leadRes.ok && Boolean(lead.lead_id), `HTTP ${leadRes.status}`)

  // ------------------------------------ the clinic says they turned up
  const attended = await post('/api/v1/outcomes', clinic.key, {
    source_system: 'zubite',
    source_event_id: `visit-${stamp}`,
    outcome: 'appointment_attended',
    lead_reference: lead.lead_id,
    occurred_at: new Date().toISOString(),
  })
  check('an attended appointment is accepted', attended.ok, `HTTP ${attended.status}`)

  const { data: afterVisit } = await admin.from('leads').select('status').eq('id', lead.lead_id).single()
  check('the lead advances to attended by trigger, not by the caller', afterVisit?.status === 'attended', String(afterVisit?.status))

  // ------------------------------------------------ and later that they paid
  const sale = await post('/api/v1/outcomes', clinic.key, {
    source_system: 'zubite',
    source_event_id: `invoice-${stamp}`,
    outcome: 'sale',
    lead_reference: lead.lead_id,
    occurred_at: new Date().toISOString(),
    amount_minor: 400000,
    currency: 'EUR',
  })
  check('a sale is accepted', sale.ok, `HTTP ${sale.status}`)

  const { data: won } = await admin.from('leads').select('status').eq('id', lead.lead_id).single()
  check('and the lead advances to won', won?.status === 'won', String(won?.status))

  // -------------------------------- the retry idempotency exists for
  const replay = await post('/api/v1/outcomes', clinic.key, {
    source_system: 'zubite',
    source_event_id: `invoice-${stamp}`,
    outcome: 'sale',
    lead_reference: lead.lead_id,
    occurred_at: new Date().toISOString(),
    amount_minor: 400000,
    currency: 'EUR',
  })
  const replayBody = await replay.json()
  check('the same operation sent twice is deduplicated', replay.ok && replayBody.deduplicated === true, `HTTP ${replay.status}`)

  const { count: saleCount } = await admin
    .from('sales')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', clinic.orgId)
  check('and there is exactly one sale, not two', saleCount === 1, `count=${saleCount}`)

  const { data: saleEvents } = await admin
    .from('tracking_events')
    .select('id, event_name, value_minor')
    .eq('organization_id', clinic.orgId)
    .eq('event_name', 'sale')
  check('exactly one Purchase would reach Meta', (saleEvents ?? []).length === 1, `events=${(saleEvents ?? []).length}`)
  check('carrying the amount', Number(saleEvents?.[0]?.value_minor) === 400000, String(saleEvents?.[0]?.value_minor))

  // ---------------------------------------------- tenancy holds at this door too
  const crossTenant = await post('/api/v1/outcomes', other.key, {
    source_system: 'zubite',
    source_event_id: `steal-${stamp}`,
    outcome: 'sale',
    lead_reference: lead.lead_id,
    occurred_at: new Date().toISOString(),
    amount_minor: 999999,
    currency: 'EUR',
  })
  check("another clinic's key cannot write to this lead", crossTenant.status === 404, `HTTP ${crossTenant.status}`)

  // ----------------------------------------------- a future date is refused here
  const future = await post('/api/v1/outcomes', clinic.key, {
    source_system: 'zubite',
    source_event_id: `future-${stamp}`,
    outcome: 'sale',
    lead_reference: lead.lead_id,
    occurred_at: new Date(Date.now() + 9 * 86400_000).toISOString(),
    amount_minor: 1000,
    currency: 'EUR',
  })
  const futureBody = await future.json()
  check(
    'a future-dated sale is refused with the field named',
    future.status === 400 && futureBody.field === 'occurred_at',
    `HTTP ${future.status} ${futureBody.error ?? ''}`,
  )

  // ------------------------------- the CRM path: their id, not ours
  const crmLeadRes = await post('/api/v1/leads', clinic.key, {
    name: 'Иван Тестов',
    phone: '+359888445566',
    email: 'ivan@example.bg',
    consent_privacy: true,
    consent_marketing: true,
    event_id: `crm-lead-${stamp}`,
    source_system: 'zubite',
    source_lead_id: `zub-${stamp}`,
  })
  const crmLead = await crmLeadRes.json()
  check('an enquiry forwarded by a CRM is accepted', crmLeadRes.ok, `HTTP ${crmLeadRes.status}`)

  const { data: linked } = await admin
    .from('leads')
    .select('source_system, source_lead_id')
    .eq('id', crmLead.lead_id)
    .single()
  check(
    'and it remembers whose lead it was',
    linked?.source_system === 'zubite' && linked?.source_lead_id === `zub-${stamp}`,
    `${linked?.source_system}/${linked?.source_lead_id}`,
  )

  // The outcome arrives knowing only the CRM's own id.
  const bySource = await post('/api/v1/outcomes', clinic.key, {
    source_system: 'zubite',
    source_event_id: `crm-visit-${stamp}`,
    outcome: 'appointment_attended',
    source_lead_id: `zub-${stamp}`,
    occurred_at: new Date().toISOString(),
  })
  check("an outcome can address the lead by the CRM's own id", bySource.ok, `HTTP ${bySource.status}`)

  const { data: crmStatus } = await admin.from('leads').select('status').eq('id', crmLead.lead_id).single()
  check('and it lands on the right patient', crmStatus?.status === 'attended', String(crmStatus?.status))

  // A CRM re-forwarding the same enquiry must link, not split the patient in two.
  await post('/api/v1/leads', clinic.key, {
    name: 'Иван Тестов',
    phone: '+359888445566',
    email: 'ivan@example.bg',
    consent_privacy: true,
    consent_marketing: true,
    event_id: `crm-lead-again-${stamp}`,
    source_system: 'zubite',
    source_lead_id: `zub-${stamp}`,
  })
  const { count: crmLeads } = await admin
    .from('leads')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', clinic.orgId)
    .eq('source_lead_id', `zub-${stamp}`)
  check('a re-forwarded enquiry does not become a second patient', crmLeads === 1, `count=${crmLeads}`)

  const unauthorised = await fetch(`${baseUrl}/api/v1/outcomes`, { method: 'POST' })
  check('the endpoint rejects an unauthenticated call', unauthorised.status === 401)
} catch (err) {
  check('setup', false, err.message)
} finally {
  for (const id of created.orgs) await admin.from('organizations').delete().eq('id', id)
  receiver.closeAllConnections?.()
  await new Promise((r) => receiver.close(r))
}

const failed = results.filter((r) => !r).length
console.log(`\n${results.length - failed}/${results.length} checks passed.`)
process.exit(failed === 0 ? 0 : 1)

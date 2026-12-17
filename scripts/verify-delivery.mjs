/**
 * Prove the delivery layer end to end, against a stand-in for a client's Stape
 * container.
 *
 * Start the application, then run:
 *   npm run verify:delivery
 *
 * Spins up a local receiver, points a throwaway organisation's integration at
 * it, drives real pipeline events, drains the queue through the real dispatch
 * endpoint, and asserts on what actually arrived - including that no raw
 * patient detail left the building. Cleans up whether it passes or fails.
 */
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { loadEnv, requireEnv } from './env.mjs'
import { encryptSecret, secretHint } from '../lib/crypto.ts'
import { generateApiKey } from '../lib/ingest/apiKeys.ts'

loadEnv()

const baseUrl = (process.env.VERIFY_BASE_URL ?? 'http://127.0.0.1:3100').replace(/\/$/, '')
const dispatchSecret = requireEnv('DISPATCH_SECRET')
const admin = createClient(
  requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
  requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
  { auth: { persistSession: false, autoRefreshToken: false } },
)

const stamp = Date.now()
const containerSecret = `container-secret-${stamp}`
const tenantBSecret = `tenant-b-secret-${stamp}`
const created = { orgs: [] }
const results = []
const received = []
const tenantBReceived = []
// Meta's Conversions API, stood in for locally. The dev server reaches it
// because META_GRAPH_BASE points here; the override is ignored in production.
const metaReceived = []
const META_PORT = 3199
const META_TOKEN = `EAAtest-token-${stamp}`

function check(name, passed, detail = '') {
  results.push({ name, passed })
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

// ------------------------------------------------------------- the receiver
const receiver = createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${containerSecret}`) {
    res.writeHead(401).end('{"error":"unauthorized"}')
    return
  }
  let body = ''
  req.on('data', (chunk) => {
    body += chunk
  })
  req.on('end', () => {
    try {
      received.push(JSON.parse(body))
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
    } catch {
      res.writeHead(400).end('{"error":"invalid_json"}')
    }
  })
})

// A genuinely separate client destination with a different credential and
// receive buffer. This is not just another row pointed at the same test sink:
// it lets the suite prove that payloads cannot cross between destinations.
const tenantBReceiver = createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${tenantBSecret}`) {
    res.writeHead(401).end('{"error":"unauthorized"}')
    return
  }
  let body = ''
  req.on('data', (chunk) => {
    body += chunk
  })
  req.on('end', () => {
    try {
      tenantBReceived.push(JSON.parse(body))
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
    } catch {
      res.writeHead(400).end('{"error":"invalid_json"}')
    }
  })
})

const metaReceiver = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => {
    body += chunk
  })
  req.on('end', () => {
    try {
      metaReceived.push({ url: req.url, body: JSON.parse(body) })
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"events_received":1}')
    } catch {
      res.writeHead(400).end('{"error":"invalid_json"}')
    }
  })
})

async function listen() {
  await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve))
  await new Promise((resolve) => tenantBReceiver.listen(0, '127.0.0.1', resolve))
  await new Promise((resolve) => metaReceiver.listen(META_PORT, '127.0.0.1', resolve))
  return {
    port: receiver.address().port,
    tenantBPort: tenantBReceiver.address().port,
  }
}

async function dispatch() {
  const response = await fetch(`${baseUrl}/api/v1/dispatch?batch=100`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${dispatchSecret}` },
  })
  if (!response.ok) throw new Error(`dispatch responded ${response.status}`)
  return response.json()
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return predicate()
}

async function makeOrg(label, endpointUrl, secret = containerSecret) {
  const { data: org, error } = await admin
    .from('organizations')
    .insert({ client_type: 'lead_generation', locale: 'bg', default_phone_country: 'BG', timezone: 'Europe/Sofia', industry: 'dental', currency: 'EUR', slug: `deliver-${label}-${stamp}`, name: `Deliver ${label}`, currency: 'EUR' })
    .select('id')
    .single()
  if (error) throw new Error(`org ${label}: ${error.message}`)
  created.orgs.push(org.id)

  if (endpointUrl) {
    const { error: intError } = await admin.from('integrations').insert({
      organization_id: org.id,
      endpoint_url: endpointUrl,
      secret_encrypted: encryptSecret(secret),
      secret_hint: secretHint(secret),
      enabled: true,
      // A new integration sends nothing until events are approved (migration 0048).
      approved_events: ['lead_created', 'lead_qualified', 'appointment_booked', 'appointment_attended', 'sale'],
    })
    if (intError) throw new Error(`integration ${label}: ${intError.message}`)
  }
  return org.id
}

async function makeLead(orgId, label, consentMarketing) {
  const { data: lead, error } = await admin
    .from('leads')
    .insert({
      organization_id: orgId,
      name: 'Мария Тестова',
      phone_e164: '+359888112233',
      email: 'maria.test@example.bg',
      consent_privacy: true,
      consent_marketing: consentMarketing,
      event_id: `deliver-${label}-${stamp}`,
      fbp: 'fb.1.1700000000.1234567890',
      fbc: 'fb.1.1700000000.IwAR-test',
      gclid: 'gclid-test',
      utm_source: 'facebook',
      utm_campaign: 'invisalign_sliven',
    })
    .select('id')
    .single()
  if (error) throw new Error(`lead ${label}: ${error.message}`)
  return lead.id
}

try {
  const { port, tenantBPort } = await listen()
  const endpoint = `http://127.0.0.1:${port}/collect`
  const tenantBEndpoint = `http://127.0.0.1:${tenantBPort}/collect`

  // ---------------------------------------------- a consented lead is sent
  const orgId = await makeOrg('a', endpoint)
  const leadId = await makeLead(orgId, 'a', true)

  const { data: containerIntegration } = await admin
    .from('integrations')
    .select('*')
    .eq('organization_id', orgId)
    .single()
  check(
    'the container bearer secret is not stored in plaintext',
    !JSON.stringify(containerIntegration ?? {}).includes(containerSecret),
  )

  await dispatch()

  const leadCreated = received.find((p) => p.event_name === 'lead_created')
  check('a consented lead_created event reaches the container', Boolean(leadCreated))
  check(
    'it carries the landing page event id for pixel deduplication',
    leadCreated?.event_id === `deliver-a-${stamp}`,
    leadCreated?.event_id ?? 'missing',
  )
  check(
    'personal data is hashed, never sent in the clear',
    leadCreated?.user_data?.ph === sha256('359888112233') &&
      leadCreated?.user_data?.em === sha256('maria.test@example.bg') &&
      leadCreated?.user_data?.fn === sha256('мария') &&
      leadCreated?.user_data?.ln === sha256('тестова'),
  )
  const asText = JSON.stringify(leadCreated ?? {})
  check(
    'no raw phone, email or name left the building',
    !asText.includes('359888112233') &&
      !asText.includes('maria.test@example.bg') &&
      !asText.includes('Мария'),
  )
  check(
    'advertising identifiers are passed through unhashed',
    leadCreated?.user_data?.fbp === 'fb.1.1700000000.1234567890' &&
      leadCreated?.attribution?.gclid === 'gclid-test',
  )
  check(
    'a browser-origin event is marked as such',
    leadCreated?.action_source === 'website',
    leadCreated?.action_source ?? '',
  )

  // -------------------------------------------------- a sale carries value
  const { error: saleError } = await admin.from('sales').insert({
    organization_id: orgId,
    lead_id: leadId,
    amount_minor: 400000,
    currency: 'EUR',
  })
  if (saleError) throw new Error(`sale: ${saleError.message}`)

  await dispatch()

  const sale = received.find((p) => p.event_name === 'sale')
  check('the sale event reaches the container', Boolean(sale))
  check('it carries the conversion value in major units', sale?.value === 4000, String(sale?.value))
  check('it carries the currency', sale?.currency === 'EUR')
  check(
    'a CRM-origin event is marked system_generated',
    sale?.action_source === 'system_generated',
    sale?.action_source ?? '',
  )

  const { data: delivered } = await admin
    .from('event_deliveries')
    .select('status, attempts, delivered_at')
    .eq('organization_id', orgId)
  check(
    'every delivery is recorded as delivered',
    (delivered ?? []).length > 0 && (delivered ?? []).every((row) => row.status === 'delivered'),
    (delivered ?? []).map((row) => row.status).join(', '),
  )

  // -------------------------- two clients reach only their own destinations
  const tenantBOrgId = await makeOrg('tenant-b', tenantBEndpoint, tenantBSecret)
  const tenantAEventId = `deliver-tenant-a-second-${stamp}`
  const tenantBEventId = `deliver-tenant-b-${stamp}`
  await makeLead(orgId, 'tenant-a-second', true)
  await makeLead(tenantBOrgId, 'tenant-b', true)
  await dispatch()

  check(
    "client A's new event reaches only client A's receiver",
    received.some((payload) => payload.event_id === tenantAEventId) &&
      !tenantBReceived.some((payload) => payload.event_id === tenantAEventId),
  )
  check(
    "client B's event reaches only client B's receiver",
    tenantBReceived.some((payload) => payload.event_id === tenantBEventId) &&
      !received.some((payload) => payload.event_id === tenantBEventId),
  )
  check(
    'each receiver sees only its own client identity',
    received.every((payload) => payload.client !== `deliver-tenant-b-${stamp}`) &&
      tenantBReceived.every((payload) => payload.client === `deliver-tenant-b-${stamp}`),
  )

  // ------------------------------------------- refused consent is not sent
  const refusedOrgId = await makeOrg('b', endpoint)
  await makeLead(refusedOrgId, 'b', false)
  const before = received.length
  await dispatch()
  check('a lead without marketing consent is never sent', received.length === before)

  const { data: skipped } = await admin
    .from('event_deliveries')
    .select('status')
    .eq('organization_id', refusedOrgId)
  check(
    'and the refusal is recorded rather than silently dropped',
    (skipped ?? []).every((row) => row.status === 'skipped_no_consent'),
    (skipped ?? []).map((row) => row.status).join(', '),
  )

  // --------------------------------------------- a dead container retries
  const deadOrgId = await makeOrg('c', 'http://127.0.0.1:9/dead')
  await makeLead(deadOrgId, 'c', true)
  await dispatch()

  const { data: failed } = await admin
    .from('event_deliveries')
    .select('status, attempts, last_error, next_attempt_at')
    .eq('organization_id', deadOrgId)
    .limit(1)
    .single()
  check('an unreachable container is recorded as failed', failed?.status === 'failed')
  check('the attempt is counted', failed?.attempts === 1, String(failed?.attempts))
  check(
    'and it is scheduled to retry later rather than hammering',
    new Date(failed?.next_attempt_at ?? 0).getTime() > Date.now(),
  )

  // -------------------------- enabling a destination recovers earlier events
  const lateOrgId = await makeOrg('late', null)
  await makeLead(lateOrgId, 'late', true)
  const { data: beforeIntegration } = await admin
    .from('event_deliveries')
    .select('status')
    .eq('organization_id', lateOrgId)
    .single()
  check(
    'an event records that no destination existed yet',
    beforeIntegration?.status === 'skipped_no_integration',
  )

  await admin.from('integrations').insert({
    organization_id: lateOrgId,
    endpoint_url: endpoint,
    secret_encrypted: encryptSecret(containerSecret),
    secret_hint: secretHint(containerSecret),
    enabled: true,
    approved_events: ['lead_created', 'lead_qualified', 'appointment_booked', 'appointment_attended', 'sale'],
  })
  const { data: requeued } = await admin
    .from('event_deliveries')
    .select('status')
    .eq('organization_id', lateOrgId)
    .single()
  check('enabling a destination requeues the earlier event', requeued?.status === 'pending')
  await dispatch()
  check(
    'the recovered event reaches the destination',
    received.some((payload) => payload.event_id === `deliver-late-${stamp}`),
  )

  // -------------------------------- overlapping workers claim only one copy
  const claimOrgId = await makeOrg('claim', endpoint)
  const claimLeadId = await makeLead(claimOrgId, 'claim', true)
  const { data: claimEvent } = await admin
    .from('tracking_events')
    .select('id')
    .eq('lead_id', claimLeadId)
    .eq('event_name', 'lead_created')
    .single()
  const claims = await Promise.all([
    admin.rpc('claim_event_deliveries', {
      batch_size: 1,
      only_tracking_event_id: claimEvent.id,
    }),
    admin.rpc('claim_event_deliveries', {
      batch_size: 1,
      only_tracking_event_id: claimEvent.id,
    }),
  ])
  if (claims.some((claim) => claim.error)) {
    throw new Error('concurrent claim RPC failed')
  }
  check(
    'overlapping workers cannot claim the same event',
    claims.reduce((sum, claim) => sum + (claim.data?.length ?? 0), 0) === 1,
  )

  // ------------------------------------ a Meta destination reaches Meta
  const { data: metaOrg } = await admin
    .from('organizations')
    .insert({ client_type: 'lead_generation', locale: 'bg', default_phone_country: 'BG', timezone: 'Europe/Sofia', industry: 'dental', currency: 'EUR', slug: `deliver-meta-${stamp}`, name: 'Deliver Meta', currency: 'EUR' })
    .select('id')
    .single()
  created.orgs.push(metaOrg.id)

  await admin.from('integrations').insert({
    organization_id: metaOrg.id,
    provider: 'meta_capi',
    meta_pixel_id: '1234567890123456',
    meta_capi_token_encrypted: encryptSecret(META_TOKEN),
    meta_capi_token_hint: secretHint(META_TOKEN),
    enabled: true,
    approved_events: ['lead_created', 'lead_qualified', 'appointment_booked', 'appointment_attended', 'sale'],
  })

  const metaLeadId = await makeLead(metaOrg.id, 'meta', true)
  await admin.from('sales').insert({
    organization_id: metaOrg.id,
    lead_id: metaLeadId,
    amount_minor: 400000,
    currency: 'EUR',
  })
  await dispatch()

  const purchase = metaReceived.find((r) => r.body?.data?.[0]?.event_name === 'Purchase')
  check('a Meta destination delivers without any container', Boolean(purchase))
  check(
    'the event arrives under the name Meta matches on',
    purchase?.body?.data?.[0]?.event_name === 'Purchase',
  )
  check(
    'the conversion value arrives as custom_data',
    purchase?.body?.data?.[0]?.custom_data?.value === 4000,
    String(purchase?.body?.data?.[0]?.custom_data?.value),
  )
  check(
    'personal data is hashed for Meta too',
    Array.isArray(purchase?.body?.data?.[0]?.user_data?.ph) &&
      purchase?.body?.data?.[0]?.user_data?.ph?.[0] === sha256('359888112233') &&
      purchase?.body?.data?.[0]?.user_data?.fn?.[0] === sha256('мария') &&
      purchase?.body?.data?.[0]?.user_data?.ln?.[0] === sha256('тестова'),
  )
  const metaText = JSON.stringify(purchase?.body?.data ?? {})
  check(
    'no raw patient detail reaches Meta',
    !metaText.includes('359888112233') &&
      !metaText.includes('maria.test@example.bg') &&
      !metaText.includes('Мария'),
  )
  check(
    'the access token travels in the body, never the URL',
    purchase?.body?.access_token === META_TOKEN && !String(purchase?.url).includes('access_token'),
    String(purchase?.url),
  )

  const { data: storedRow } = await admin
    .from('integrations')
    .select('*')
    .eq('organization_id', metaOrg.id)
    .single()
  check(
    'the token is stored encrypted',
    Boolean(storedRow?.meta_capi_token_encrypted) &&
      !storedRow.meta_capi_token_encrypted.includes(META_TOKEN),
  )
  // Stronger than checking the one column we expect to be safe: whatever a
  // future writer adds, no column of this row may hold the token in the clear.
  check(
    'and no column of the stored row holds it in the clear',
    !JSON.stringify(storedRow ?? {}).includes(META_TOKEN),
  )

  // -------------------- a landing page reads config and triggers one Lead
  const generatedKey = generateApiKey()
  await admin.from('api_keys').insert({
    organization_id: metaOrg.id,
    name: 'Delivery verification landing page',
    key_prefix: generatedKey.prefix,
    key_hash: generatedKey.hash,
  })

  const configResponse = await fetch(`${baseUrl}/api/v1/config`, {
    headers: { Authorization: `Bearer ${generatedKey.key}` },
  })
  const config = await configResponse.json()
  check(
    'the landing page can read its public pixel id through its ingestion key',
    configResponse.ok && config.meta_pixel_id === '1234567890123456',
  )

  const { data: secondMetaOrg } = await admin
    .from('organizations')
    .insert({ client_type: 'lead_generation', locale: 'bg', default_phone_country: 'BG', timezone: 'Europe/Sofia', industry: 'dental', currency: 'EUR', slug: `deliver-meta-second-${stamp}`, name: 'Deliver Meta Second', currency: 'EUR' })
    .select('id')
    .single()
  created.orgs.push(secondMetaOrg.id)
  await admin.from('integrations').insert({
    organization_id: secondMetaOrg.id,
    provider: 'meta_capi',
    meta_pixel_id: '9999999999999999',
    meta_capi_token_encrypted: encryptSecret(`EAAtest-second-${stamp}`),
    meta_capi_token_hint: secretHint(`EAAtest-second-${stamp}`),
    enabled: true,
  })
  const secondKey = generateApiKey()
  await admin.from('api_keys').insert({
    organization_id: secondMetaOrg.id,
    name: 'Second client landing page',
    key_prefix: secondKey.prefix,
    key_hash: secondKey.hash,
  })
  const secondConfigResponse = await fetch(`${baseUrl}/api/v1/config`, {
    headers: { Authorization: `Bearer ${secondKey.key}` },
  })
  const secondConfig = await secondConfigResponse.json()
  check(
    "each landing-page key resolves only its own client's pixel",
    secondConfigResponse.ok &&
      secondConfig.meta_pixel_id === '9999999999999999' &&
      secondConfig.meta_pixel_id !== config.meta_pixel_id,
  )

  const immediateEventId = `deliver-immediate-${stamp}`
  const leadResponse = await fetch(`${baseUrl}/api/v1/leads`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${generatedKey.key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: 'Мария Незабавна',
      phone: '0888 445 566',
      consent_privacy: true,
      consent_marketing: true,
      event_id: immediateEventId,
      first_touch: { utm_source: 'meta' },
      last_touch: { utm_source: 'meta' },
    }),
  })
  check('central ingestion accepts the landing-page lead', leadResponse.ok)
  check(
    'Clear Advance delivers the matching server Lead after responding',
    await waitFor(() =>
      metaReceived.some(
        (request) => request.body?.data?.[0]?.event_id === immediateEventId,
      ),
    ),
  )

  // ------------------------- a new integration fails closed (migration 0048)
  // secondMetaOrg was created without approving anything, so it is the real-database
  // proof of the default: the row says nothing is approved, and a lead is recorded but not sent.
  const { data: secondRow } = await admin
    .from('integrations')
    .select('approved_events')
    .eq('organization_id', secondMetaOrg.id)
    .single()
  check(
    'a new integration starts with nothing approved',
    Array.isArray(secondRow?.approved_events) && secondRow.approved_events.length === 0,
    JSON.stringify(secondRow?.approved_events),
  )
  const heldBackLead = await fetch(`${baseUrl}/api/v1/leads`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secondKey.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Мария Неодобрена',
      phone: '0888 667 788',
      consent_privacy: true,
      consent_marketing: true,
      event_id: `deliver-heldback-${stamp}`,
      first_touch: { utm_source: 'meta' },
      last_touch: { utm_source: 'meta' },
    }),
  })
  check('the lead is accepted and recorded', heldBackLead.ok)
  await dispatch()
  const { data: heldBack } = await admin
    .from('event_deliveries')
    .select('status')
    .eq('organization_id', secondMetaOrg.id)
  check(
    'the unapproved event is held back, not sent',
    heldBack?.length === 1 && heldBack[0].status === 'skipped_event_not_approved',
    JSON.stringify(heldBack),
  )
  check(
    'nothing reached the second client pixel',
    !metaReceived.some((request) => String(request.url).includes('9999999999999999')),
  )
  const { count: recordedEvents } = await admin
    .from('tracking_events')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', secondMetaOrg.id)
  check('the CRM still records the event', recordedEvents === 1, String(recordedEvents))

  // ------------------------------------------------- the endpoint is guarded
  const unauthorised = await fetch(`${baseUrl}/api/v1/dispatch`, { method: 'POST' })
  check('the dispatch endpoint rejects an unauthenticated call', unauthorised.status === 401)
} catch (err) {
  check('setup', false, err.message)
} finally {
  for (const id of created.orgs) await admin.from('organizations').delete().eq('id', id)
  // Drop keep-alive sockets first; closing the server with any still open
  // crashes the process on Windows before the results are printed.
  receiver.closeAllConnections?.()
  tenantBReceiver.closeAllConnections?.()
  metaReceiver.closeAllConnections?.()
  await new Promise((resolve) => receiver.close(resolve))
  await new Promise((resolve) => tenantBReceiver.close(resolve))
  await new Promise((resolve) => metaReceiver.close(resolve))
}

const failedChecks = results.filter((r) => !r.passed)
console.log(`\n${results.length - failedChecks.length}/${results.length} checks passed.`)
process.exit(failedChecks.length === 0 ? 0 : 1)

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
const created = { orgs: [] }
const results = []
const received = []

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

async function listen() {
  await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve))
  return receiver.address().port
}

async function dispatch() {
  const response = await fetch(`${baseUrl}/api/v1/dispatch?batch=100`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${dispatchSecret}` },
  })
  if (!response.ok) throw new Error(`dispatch responded ${response.status}`)
  return response.json()
}

async function makeOrg(label, endpointUrl) {
  const { data: org, error } = await admin
    .from('organizations')
    .insert({ slug: `deliver-${label}-${stamp}`, name: `Deliver ${label}`, currency: 'EUR' })
    .select('id')
    .single()
  if (error) throw new Error(`org ${label}: ${error.message}`)
  created.orgs.push(org.id)

  if (endpointUrl) {
    const { error: intError } = await admin.from('integrations').insert({
      organization_id: org.id,
      endpoint_url: endpointUrl,
      secret: containerSecret,
      enabled: true,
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
  const port = await listen()
  const endpoint = `http://127.0.0.1:${port}/collect`

  // ---------------------------------------------- a consented lead is sent
  const orgId = await makeOrg('a', endpoint)
  const leadId = await makeLead(orgId, 'a', true)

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
      leadCreated?.user_data?.em === sha256('maria.test@example.bg'),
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
  await new Promise((resolve) => receiver.close(resolve))
}

const failedChecks = results.filter((r) => !r.passed)
console.log(`\n${results.length - failedChecks.length}/${results.length} checks passed.`)
process.exit(failedChecks.length === 0 ? 0 : 1)

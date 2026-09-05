/**
 * Exercise the real HTTP ingestion boundary and prove consent controls storage.
 *
 * Start the application, then run:
 *   npm run verify:ingestion
 *
 * VERIFY_BASE_URL may override the default http://127.0.0.1:3101. Temporary
 * leads and credentials are removed whether the verification passes or fails.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { loadEnv, requireEnv } from './env.mjs'

loadEnv()

const baseUrl = (process.env.VERIFY_BASE_URL ?? 'http://127.0.0.1:3101').replace(/\/$/, '')
const admin = createClient(
  requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
  requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
  { auth: { persistSession: false, autoRefreshToken: false } },
)

const created = { keyId: null, eventIds: [] }
const results = []

function check(name, passed, detail = '') {
  results.push({ name, passed })
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

const identifiers = {
  fbclid: 'verify-fbclid',
  gclid: 'verify-gclid',
  gbraid: 'verify-gbraid',
  wbraid: 'verify-wbraid',
  ttclid: 'verify-ttclid',
  msclkid: 'verify-msclkid',
  fbp: 'must-not-hide-in-json',
  fbc: 'must-not-hide-in-json',
}

async function send(key, consentMarketing, suffix) {
  const eventId = `verify-consent-${suffix}-${Date.now()}-${randomBytes(4).toString('hex')}`
  created.eventIds.push(eventId)

  const response = await fetch(`${baseUrl}/api/v1/leads`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: `Verify ${suffix}`,
      phone: '0888 123 456',
      consent_privacy: true,
      consent_marketing: consentMarketing,
      event_id: eventId,
      fbp: 'fb.1.browser',
      fbc: 'fb.1.click',
      first_touch: { utm_source: 'meta', ...identifiers },
      last_touch: { utm_campaign: 'verification', ...identifiers },
    }),
  })

  const body = await response.json().catch(() => null)
  if (!response.ok || body?.ok !== true) {
    throw new Error(`ingestion ${suffix}: HTTP ${response.status}`)
  }
  return eventId
}

try {
  const { data: org, error: orgError } = await admin
    .from('organizations')
    .select('id')
    .eq('slug', 'kamborlieva')
    .single()
  if (orgError) throw new Error(`organisation: ${orgError.message}`)

  const key = `ca_sk_${randomBytes(32).toString('base64url')}`
  const keyHash = createHash('sha256').update(key).digest('hex')
  const { data: apiKey, error: keyError } = await admin
    .from('api_keys')
    .insert({
      organization_id: org.id,
      name: 'Consent verification',
      key_prefix: key.slice(0, 12),
      key_hash: keyHash,
    })
    .select('id')
    .single()
  if (keyError) throw new Error(`api key: ${keyError.message}`)
  created.keyId = apiKey.id

  const consentedId = await send(key, true, 'granted')
  const refusedId = await send(key, false, 'refused')

  const { data: rows, error: rowsError } = await admin
    .from('leads')
    .select('event_id, consent_marketing, fbclid, gclid, gbraid, wbraid, fbp, fbc, first_touch, last_touch')
    .in('event_id', [consentedId, refusedId])
  if (rowsError) throw new Error(`read leads: ${rowsError.message}`)

  const consented = rows.find((row) => row.event_id === consentedId)
  const refused = rows.find((row) => row.event_id === refusedId)

  check('consented lead stores Meta browser identity', consented?.fbp === 'fb.1.browser' && consented?.fbc === 'fb.1.click')
  check('consented lead stores Google click identity', consented?.gclid === identifiers.gclid && consented?.gbraid === identifiers.gbraid && consented?.wbraid === identifiers.wbraid)
  check('refused lead stores no indexed advertising identity', refused != null && ['fbclid', 'gclid', 'gbraid', 'wbraid', 'fbp', 'fbc'].every((keyName) => refused[keyName] === null))

  const refusedTouches = [refused?.first_touch ?? {}, refused?.last_touch ?? {}]
  check('refused lead stores no advertising identity in touch JSON', refusedTouches.every((touch) => Object.keys(identifiers).every((keyName) => touch[keyName] === undefined)))
  check('refused lead retains ordinary UTM source context', refused?.first_touch?.utm_source === 'meta' && refused?.last_touch?.utm_campaign === 'verification')

  const expiredAt = new Date(Date.now() - 91 * 86400000).toISOString()
  const { error: ageError } = await admin
    .from('leads')
    .update({ created_at: expiredAt })
    .eq('event_id', consentedId)
  if (ageError) throw new Error(`age lead: ${ageError.message}`)

  const { error: purgeError } = await admin.rpc('purge_expired_ad_identity')
  if (purgeError) throw new Error(`purge identity: ${purgeError.message}`)

  const { data: expired, error: expiredError } = await admin
    .from('leads')
    .select('fbclid, gclid, gbraid, wbraid, fbp, fbc, first_touch, last_touch')
    .eq('event_id', consentedId)
    .single()
  if (expiredError) throw new Error(`read expired lead: ${expiredError.message}`)

  check('90-day purge removes indexed advertising identity', ['fbclid', 'gclid', 'gbraid', 'wbraid', 'fbp', 'fbc'].every((keyName) => expired[keyName] === null))
  check('90-day purge removes advertising identity from touch JSON', [expired.first_touch, expired.last_touch].every((touch) => Object.keys(identifiers).every((keyName) => touch[keyName] === undefined)))
  check('90-day purge retains ordinary UTM context', expired.first_touch.utm_source === 'meta' && expired.last_touch.utm_campaign === 'verification')
} catch (error) {
  check('setup and HTTP ingestion', false, error instanceof Error ? error.message : String(error))
} finally {
  if (created.eventIds.length > 0) {
    await admin.from('leads').delete().in('event_id', created.eventIds)
  }
  if (created.keyId) await admin.from('api_keys').delete().eq('id', created.keyId)
}

const failed = results.filter((result) => !result.passed)
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`)
process.exit(failed.length === 0 ? 0 : 1)

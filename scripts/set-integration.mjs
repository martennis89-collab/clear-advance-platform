/**
 * Point an organisation at its Stape container.
 *
 *   node scripts/set-integration.mjs <org-slug> <endpoint-url> <secret> [--test] [--disabled]
 *
 * The endpoint must be on the client's own registrable domain - the same one
 * their landing page runs on - or the container's cookies are third-party again
 * and server-side tagging buys nothing.
 */
import { createClient } from '@supabase/supabase-js'
import { loadEnv, requireEnv } from './env.mjs'
import { encryptSecret, secretHint } from '../lib/crypto.ts'

loadEnv()

const [slug, endpoint, ...rest] = process.argv.slice(2)
if (!slug || !endpoint) {
  console.error('Usage: node scripts/set-integration.mjs <org-slug> <https endpoint> <secret> [--test] [--disabled]')
  process.exit(1)
}
if (!endpoint.startsWith('https://') && !endpoint.startsWith('http://127.0.0.1')) {
  console.error('The endpoint must be https (http is allowed only for 127.0.0.1 in local verification).')
  process.exit(1)
}

const secret = rest.find((arg) => !arg.startsWith('--')) ?? null
if (!secret) {
  console.error('A container bearer secret is required.')
  process.exit(1)
}
const testMode = rest.includes('--test')
const enabled = !rest.includes('--disabled')

const admin = createClient(
  requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
  requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
  { auth: { persistSession: false, autoRefreshToken: false } },
)

const { data: org, error: orgError } = await admin
  .from('organizations')
  .select('id, name, domain')
  .eq('slug', slug)
  .maybeSingle()
if (orgError || !org) {
  console.error(`No organisation with slug "${slug}".`)
  process.exit(1)
}

const { error } = await admin
  .from('integrations')
  .upsert(
    {
      organization_id: org.id,
      provider: 'stape',
      endpoint_url: endpoint,
      secret: null,
      secret_encrypted: encryptSecret(secret),
      secret_hint: secretHint(secret),
      enabled,
      test_mode: testMode,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'organization_id' },
  )
if (error) {
  console.error('Could not save the integration:', error.message)
  process.exit(1)
}

// A destination created here sends nothing until a platform admin approves events
// in the console (Approved events). An existing row keeps whatever it had.
console.log('Note: events are only sent once approved at /admin/clients/' + slug + ' (Approved events).')
console.log(`${org.name}: ${enabled ? 'enabled' : 'disabled'}${testMode ? ' (test mode)' : ''} -> ${endpoint}`)
if (org.domain && !endpoint.includes(org.domain)) {
  console.warn(`Warning: the endpoint is not on ${org.domain}. First-party cookies need the same registrable domain as the landing page.`)
}

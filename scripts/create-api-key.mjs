/**
 * Mint an ingestion API key for a client's landing page.
 *
 *   node scripts/create-api-key.mjs <org-slug> "<name>"
 *
 * The key is printed once and never stored in plaintext - only its SHA-256 hash
 * goes into the database. If it is lost, revoke the row and mint another.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { loadEnv, requireEnv } from './env.mjs'

loadEnv()

// Must stay in step with lib/ingest/apiKeys.ts.
const KEY_PREFIX = 'ca_sk_'

const [orgSlug, name] = process.argv.slice(2)
if (!orgSlug || !name) {
  console.error('Usage: node scripts/create-api-key.mjs <org-slug> "<name>"')
  process.exit(1)
}

const admin = createClient(
  requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
  requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
  { auth: { persistSession: false, autoRefreshToken: false } },
)

const { data: org, error: orgError } = await admin
  .from('organizations')
  .select('id, name')
  .eq('slug', orgSlug)
  .maybeSingle()
if (orgError || !org) {
  console.error(`No organisation with slug "${orgSlug}".`)
  process.exit(1)
}

const key = KEY_PREFIX + randomBytes(32).toString('base64url')
const keyHash = createHash('sha256').update(key).digest('hex')

const { error } = await admin.from('api_keys').insert({
  organization_id: org.id,
  name,
  key_prefix: key.slice(0, KEY_PREFIX.length + 6),
  key_hash: keyHash,
})
if (error) {
  console.error('Could not store the key:', error.message)
  process.exit(1)
}

console.log(`\nAPI key for ${org.name} — shown once, store it now:\n`)
console.log(`  ${key}\n`)
console.log('Set it in the landing page as CLEAR_ADVANCE_API_KEY.\n')

/**
 * Mint a partner key: the credential that lets a partner create the
 * organisations it manages through POST /api/v1/partner/organizations.
 *
 *   node scripts/create-partner-key.mjs <partner-slug> "<partner name>"
 *   node scripts/create-partner-key.mjs zubite "Zubite.bg"
 *
 * The partner row is created on first use and reused afterwards. The key is
 * printed once and only its SHA-256 hash is stored.
 *
 * This key creates tenants. Treat it as the most sensitive value in any
 * environment it is placed in, and revoke it (set partner_keys.revoked_at) the
 * moment it may have been exposed.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { loadEnv, requireEnv } from './env.mjs'

loadEnv()

// Must stay in step with lib/ingest/partnerKeys.ts.
const PARTNER_KEY_PREFIX = 'ca_pk_'
const SLUG = /^[a-z0-9][a-z0-9-]{0,46}[a-z0-9]$/

const [slug, name] = process.argv.slice(2)
if (!slug || !name || !SLUG.test(slug)) {
  console.error('Usage: node scripts/create-partner-key.mjs <partner-slug> "<partner name>"')
  process.exit(1)
}

const url = requireEnv('NEXT_PUBLIC_SUPABASE_URL')
const admin = createClient(url, requireEnv('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
})

let { data: partner } = await admin.from('partners').select('id, name').eq('slug', slug).maybeSingle()
if (!partner) {
  const { data, error } = await admin.from('partners').insert({ slug, name }).select('id, name').single()
  if (error || !data) {
    console.error('Could not create the partner.', error?.message ?? '')
    process.exit(1)
  }
  partner = data
}

const key = PARTNER_KEY_PREFIX + randomBytes(32).toString('base64url')
const { error: keyError } = await admin.from('partner_keys').insert({
  partner_id: partner.id,
  name: 'Primary',
  key_prefix: key.slice(0, PARTNER_KEY_PREFIX.length + 6),
  key_hash: createHash('sha256').update(key).digest('hex'),
})
if (keyError) {
  console.error('Could not store the key.', keyError.message)
  process.exit(1)
}

// Printed because minting into the wrong database is the easy mistake here: a
// key minted against local Supabase will be rejected by production, silently
// from the partner's point of view.
console.log(`Database: ${url}`)
console.log(`Partner:  ${partner.name} (${slug})`)
console.log('')
console.log(key)
console.log('')
console.log('Shown once. Only its hash is stored.')

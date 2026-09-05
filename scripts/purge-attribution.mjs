/** Remove advertising identifiers after the documented 90-day retention period. */
import { createClient } from '@supabase/supabase-js'
import { loadEnv, requireEnv } from './env.mjs'

loadEnv()

const admin = createClient(
  requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
  requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
  { auth: { persistSession: false, autoRefreshToken: false } },
)

const { data, error } = await admin.rpc('purge_expired_ad_identity')
if (error) {
  console.error('Could not purge expired advertising identity:', error.message)
  process.exit(1)
}

console.log(`Purged advertising identity from ${Number(data)} expired lead(s).`)

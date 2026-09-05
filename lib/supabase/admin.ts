import { createClient } from '@supabase/supabase-js'
import { supabaseUrl } from '@/lib/env'

/**
 * Service-role client. BYPASSES ROW LEVEL SECURITY.
 *
 * This file is the only place in the repository allowed to read
 * SUPABASE_SERVICE_ROLE_KEY. Every caller must scope its own queries by
 * organization_id, because the database will not do it here.
 *
 * Used by exactly two things: the lead ingestion route (which has an API key,
 * not a user session) and the scripts/ helpers.
 */
export function createSupabaseAdminClient() {
  if (typeof window !== 'undefined') {
    throw new Error('The service-role client must never be created in the browser.')
  }

  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) throw new Error('Missing environment variable: SUPABASE_SERVICE_ROLE_KEY')

  return createClient(supabaseUrl(), key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

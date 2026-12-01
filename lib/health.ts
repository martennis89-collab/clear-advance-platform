import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { supabaseAnonKey, supabaseUrl } from '@/lib/env'

/**
 * What GET /api/health checks: that the app can reach its database through
 * the same API every page uses, within a few seconds.
 *
 * The probe calls public.health_check() (0035) as the anonymous role: the
 * one function anon may run, which reads no table and returns true. Nothing
 * needs the service-role key, and a failure says only "unavailable": no error
 * text, host or version leaves through a public endpoint.
 */

export const HEALTH_TIMEOUT_MS = 3_000

export type HealthResult = { ok: true } | { ok: false }

export async function checkDatabase(
  client?: SupabaseClient,
  timeoutMs = HEALTH_TIMEOUT_MS,
): Promise<HealthResult> {
  try {
    const supabase =
      client ??
      createClient(supabaseUrl(), supabaseAnonKey(), {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    const { data, error } = await supabase
      .rpc('health_check')
      .abortSignal(AbortSignal.timeout(timeoutMs))
    return !error && data === true ? { ok: true } : { ok: false }
  } catch {
    // Missing env, network failure, timeout: all the same answer.
    return { ok: false }
  }
}

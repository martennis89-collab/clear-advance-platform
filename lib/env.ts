/**
 * Environment access in one place, so a missing variable fails loudly at the
 * point of use instead of producing a confusing Supabase error later.
 */

function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`Missing environment variable: ${name}`)
  return value
}

export function supabaseUrl(): string {
  return required('NEXT_PUBLIC_SUPABASE_URL', process.env.NEXT_PUBLIC_SUPABASE_URL)
}

export function supabaseAnonKey(): string {
  return required('NEXT_PUBLIC_SUPABASE_ANON_KEY', process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
}

/**
 * The agency's read-only Meta system-user token (`ads_read` only), used to read
 * campaign spend for the monthly report. Optional: unset, every sync records a
 * `no_token` failure in the console instead of the report silently showing zero.
 */
export function metaAdsReadToken(): string | undefined {
  return process.env.META_ADS_READ_TOKEN || undefined
}

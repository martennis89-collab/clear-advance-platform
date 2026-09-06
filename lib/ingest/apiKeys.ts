import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Ingestion API keys.
 *
 * A key looks like `ca_sk_<43 url-safe chars>`. Only its SHA-256 hash is stored,
 * so a database dump does not hand an attacker the ability to write leads.
 *
 * The tenant is resolved FROM THE KEY. Nothing in a request body may influence
 * which organisation a lead lands in.
 */

export const KEY_PREFIX = 'ca_sk_'

export function generateApiKey(): { key: string; hash: string; prefix: string } {
  const key = KEY_PREFIX + randomBytes(32).toString('base64url')
  return { key, hash: hashApiKey(key), prefix: key.slice(0, KEY_PREFIX.length + 6) }
}

export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}

/** Extract the bearer token from an Authorization header. */
export function bearerToken(header: string | null): string | null {
  if (!header) return null
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  const token = match?.[1]?.trim()
  return token && token.startsWith(KEY_PREFIX) ? token : null
}

export interface ResolvedKey {
  apiKeyId: string
  organizationId: string
  organization: {
    slug: string
    name: string
    timezone: string
    locale: 'bg' | 'en'
    default_phone_country: string
    client_type: string
    notification_email: string | null
    patient_email_from: string | null
    patient_email_reply_to: string | null
  }
}

/**
 * Look the key up and return the organisation it belongs to, or null.
 *
 * Requires a service-role client: api_keys has RLS enabled with no policies at
 * all, so nothing else can read it.
 */
export async function resolveApiKey(
  admin: SupabaseClient,
  key: string,
): Promise<ResolvedKey | null> {
  const hash = hashApiKey(key)

  const { data, error } = await admin
    .from('api_keys')
    .select('id, organization_id, key_hash, revoked_at, organizations!inner(slug, name, timezone, locale, default_phone_country, client_type, notification_email, patient_email_from, patient_email_reply_to)')
    .eq('key_hash', hash)
    .is('revoked_at', null)
    .maybeSingle()

  if (error || !data) return null

  // The lookup above is already an equality match on the hash; this comparison
  // exists so the final accept/reject decision is not timing-variable.
  const presented = Buffer.from(hash, 'hex')
  const stored = Buffer.from(String(data.key_hash), 'hex')
  if (presented.length !== stored.length || !timingSafeEqual(presented, stored)) return null

  const organization = data.organizations as unknown as ResolvedKey['organization'] | null
  if (!organization || organization.client_type === 'ecommerce') return null

  return {
    apiKeyId: String(data.id),
    organizationId: String(data.organization_id),
    organization,
  }
}

/** Fire-and-forget: a failed touch must never fail an ingestion. */
export async function touchApiKey(admin: SupabaseClient, apiKeyId: string): Promise<void> {
  try {
    await admin
      .from('api_keys')
      .update({ last_used_at: new Date().toISOString() })
      .eq('id', apiKeyId)
  } catch {
    // ignore
  }
}

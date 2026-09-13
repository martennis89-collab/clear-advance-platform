import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Partner keys.
 *
 * A partner key creates organisations; an ingestion key (`ca_sk_`) writes leads
 * into one. They use different prefixes on purpose. `bearerToken` in apiKeys.ts
 * only accepts `ca_sk_` and `partnerBearerToken` below only accepts `ca_pk_`, so
 * neither kind of key can ever be presented where the other belongs, however a
 * route is later edited.
 */

export const PARTNER_KEY_PREFIX = 'ca_pk_'

export function generatePartnerKey(): { key: string; hash: string; prefix: string } {
  const key = PARTNER_KEY_PREFIX + randomBytes(32).toString('base64url')
  return { key, hash: hashPartnerKey(key), prefix: key.slice(0, PARTNER_KEY_PREFIX.length + 6) }
}

export function hashPartnerKey(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}

export function partnerBearerToken(header: string | null): string | null {
  if (!header) return null
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  const token = match?.[1]?.trim()
  return token && token.startsWith(PARTNER_KEY_PREFIX) ? token : null
}

export interface ResolvedPartner {
  partnerKeyId: string
  partnerId: string
  partnerSlug: string
  partnerName: string
}

/** Requires a service-role client: partner_keys has RLS with no policies. */
export async function resolvePartnerKey(
  admin: SupabaseClient,
  key: string,
): Promise<ResolvedPartner | null> {
  const hash = hashPartnerKey(key)
  const { data, error } = await admin
    .from('partner_keys')
    .select('id, partner_id, key_hash, partners!inner(slug, name)')
    .eq('key_hash', hash)
    .is('revoked_at', null)
    .maybeSingle()
  if (error || !data) return null

  const presented = Buffer.from(hash, 'hex')
  const stored = Buffer.from(String(data.key_hash), 'hex')
  if (presented.length !== stored.length || !timingSafeEqual(presented, stored)) return null

  const partner = data.partners as unknown as { slug: string; name: string } | null
  if (!partner) return null
  return {
    partnerKeyId: String(data.id),
    partnerId: String(data.partner_id),
    partnerSlug: partner.slug,
    partnerName: partner.name,
  }
}

export async function touchPartnerKey(admin: SupabaseClient, partnerKeyId: string): Promise<void> {
  try {
    await admin
      .from('partner_keys')
      .update({ last_used_at: new Date().toISOString() })
      .eq('id', partnerKeyId)
  } catch {
    // ignore
  }
}

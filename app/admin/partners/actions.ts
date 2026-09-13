'use server'

import { revalidatePath } from 'next/cache'
import { requirePlatformAdmin } from '@/lib/auth'
import { generatePartnerKey } from '@/lib/ingest/partnerKeys'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

const SLUG = /^[a-z0-9][a-z0-9-]{0,46}[a-z0-9]$/

export interface MintPartnerKeyState {
  key?: string
  error?: string
  revoked?: number
}

/**
 * Mint a partner key from the console, so enrolling a partner never needs the
 * production service-role key on someone's laptop.
 *
 * Minting revokes every other active key for the partner. A partner key creates
 * tenants, and a forgotten one still in an old environment is exactly the kind
 * of credential nobody remembers to rotate. The new key is stored first and the
 * others revoked only after, so a failed mint can never leave the partner with
 * no working key at all.
 *
 * Service role throughout: partners and partner_keys have no policies, on
 * purpose. The platform-admin guard above is what stands in front of it.
 */
export async function mintPartnerKey(
  _previous: MintPartnerKeyState | null,
  formData: FormData,
): Promise<MintPartnerKeyState> {
  await requirePlatformAdmin()

  const slug = String(formData.get('slug') ?? '').trim().toLowerCase()
  const name = String(formData.get('name') ?? '').trim()
  if (!SLUG.test(slug)) return { error: 'The partner id must use lowercase letters, numbers, and hyphens.' }
  if (!name) return { error: 'Enter the partner name.' }

  const admin = createSupabaseAdminClient()
  let { data: partner } = await admin.from('partners').select('id').eq('slug', slug).maybeSingle()
  if (!partner) {
    const { data, error } = await admin.from('partners').insert({ slug, name }).select('id').single()
    if (error || !data) {
      return { error: 'Could not create the partner. Check that migration 0028 has been applied.' }
    }
    partner = data
  }

  const { key, hash, prefix } = generatePartnerKey()
  const { data: minted, error: keyError } = await admin
    .from('partner_keys')
    .insert({ partner_id: partner.id, name: 'Console', key_prefix: prefix, key_hash: hash })
    .select('id')
    .single()
  if (keyError || !minted) return { error: 'Could not store the key. Nothing was changed.' }

  const { data: revoked } = await admin
    .from('partner_keys')
    .update({ revoked_at: new Date().toISOString() })
    .eq('partner_id', partner.id)
    .neq('id', minted.id)
    .is('revoked_at', null)
    .select('id')

  revalidatePath('/admin')
  // Returned once, to be shown once. Only the hash is kept.
  return { key, revoked: revoked?.length ?? 0 }
}

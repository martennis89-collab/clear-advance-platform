'use server'

import { createHash, randomBytes } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { requirePlatformAdmin } from '@/lib/auth'
import { encryptSecret, secretHint } from '@/lib/crypto'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { createSupabaseServerClient } from '@/lib/supabase/server'

/**
 * Onboarding, as a console rather than a folder of shell scripts.
 *
 * Every action re-checks requirePlatformAdmin, and every write below runs as
 * the signed-in user so RLS remains the real boundary. The exception is minting
 * an API key: `api_keys` has no policy by design - a key hash must be invisible
 * to every signed-in user - so that one write uses the service role, and is the
 * only place in this file that does.
 */

const KEY_PREFIX = 'ca_sk_'

function text(form: FormData, field: string): string {
  return String(form.get(field) ?? '').trim()
}

export async function createOrganization(formData: FormData) {
  await requirePlatformAdmin()

  const slug = text(formData, 'slug').toLowerCase()
  const name = text(formData, 'name')
  if (!name) throw new Error('name_required')
  if (!/^[a-z0-9][a-z0-9-]{0,46}[a-z0-9]$/.test(slug)) throw new Error('invalid_slug')

  const supabase = await createSupabaseServerClient()
  const { error } = await supabase.from('organizations').insert({
    slug,
    name,
    domain: text(formData, 'domain') || null,
    currency: text(formData, 'currency') || 'EUR',
    timezone: text(formData, 'timezone') || 'Europe/Sofia',
  })

  if (error) {
    throw new Error(error.code === '23505' ? 'slug_taken' : 'create_failed')
  }

  revalidatePath('/admin')
  redirect(`/admin/clients/${slug}`)
}

export async function saveDestination(formData: FormData) {
  await requirePlatformAdmin()

  const slug = text(formData, 'org')
  const provider = text(formData, 'provider')
  if (provider !== 'meta_capi' && provider !== 'stape') throw new Error('invalid_provider')

  const supabase = await createSupabaseServerClient()
  const { data: org } = await supabase
    .from('organizations')
    .select('id')
    .eq('slug', slug)
    .maybeSingle()
  if (!org) throw new Error('unknown_organization')

  const { data: existing } = await supabase
    .from('integrations')
    .select('id, meta_capi_token_encrypted, meta_capi_token_hint, secret_encrypted, secret_hint')
    .eq('organization_id', org.id)
    .maybeSingle()

  const row: Record<string, unknown> = {
    organization_id: org.id,
    provider,
    enabled: formData.get('enabled') === 'on',
    test_mode: formData.get('test_mode') === 'on',
  }

  if (provider === 'meta_capi') {
    row.endpoint_url = null
    row.secret = null
    const pixelId = text(formData, 'meta_pixel_id')
    if (!/^\d{5,30}$/.test(pixelId)) throw new Error('invalid_pixel_id')
    row.meta_pixel_id = pixelId
    row.meta_test_event_code = text(formData, 'meta_test_event_code') || null

    const token = text(formData, 'meta_capi_token')
    if (token) {
      row.meta_capi_token_encrypted = encryptSecret(token)
      row.meta_capi_token_hint = secretHint(token)
    } else {
      // An empty token field means "leave it alone", so that changing test mode
      // does not require pasting the credential again. Only a new value
      // replaces it, and the old one is never sent to the browser to be echoed
      // back here.
      if (!existing?.meta_capi_token_encrypted) throw new Error('token_required')
      row.meta_capi_token_encrypted = existing.meta_capi_token_encrypted
      row.meta_capi_token_hint = existing.meta_capi_token_hint
    }
  } else {
    row.endpoint_url = text(formData, 'endpoint_url')
    row.secret = null
    row.meta_pixel_id = null
    row.meta_capi_token_encrypted = null
    row.meta_capi_token_hint = null
    row.meta_test_event_code = null

    const secret = text(formData, 'secret')
    if (secret) {
      row.secret_encrypted = encryptSecret(secret)
      row.secret_hint = secretHint(secret)
    } else {
      if (row.enabled && !existing?.secret_encrypted) throw new Error('secret_required')
      row.secret_encrypted = existing?.secret_encrypted ?? null
      row.secret_hint = existing?.secret_hint ?? null
    }
  }

  const { error } = existing
    ? await supabase.from('integrations').update(row).eq('id', existing.id)
    : await supabase.from('integrations').insert(row)

  if (error) throw new Error(error.message)

  revalidatePath(`/admin/clients/${slug}`)
}

export async function mintApiKey(
  _previous: { key?: string; error?: string } | null,
  formData: FormData,
): Promise<{ key?: string; error?: string }> {
  await requirePlatformAdmin()

  const slug = text(formData, 'org')
  const name = text(formData, 'name') || 'Landing page'

  const supabase = await createSupabaseServerClient()
  const { data: org } = await supabase
    .from('organizations')
    .select('id')
    .eq('slug', slug)
    .maybeSingle()
  if (!org) return { error: 'Unknown organisation.' }

  const key = KEY_PREFIX + randomBytes(32).toString('base64url')
  const keyHash = createHash('sha256').update(key).digest('hex')

  // Service role: api_keys is invisible under RLS to everyone, deliberately.
  const admin = createSupabaseAdminClient()
  const { error } = await admin.from('api_keys').insert({
    organization_id: org.id,
    name,
    key_prefix: key.slice(0, KEY_PREFIX.length + 6),
    key_hash: keyHash,
  })
  if (error) return { error: 'Could not store the key.' }

  revalidatePath(`/admin/clients/${slug}`)
  // Returned once, to be shown once. Only the hash is kept.
  return { key }
}

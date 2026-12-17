'use server'

import { organizationSettings } from '@/lib/organization-settings'
import { createHash, randomBytes } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { requirePlatformAdmin } from '@/lib/auth'
import { encryptSecret, secretHint } from '@/lib/crypto'
import { dispatchTrackingEvent } from '@/lib/delivery/dispatch'
import { parseApprovedEvents } from '@/lib/delivery/event-policy'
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

export interface CreateMetaClientState {
  error?: string
  ecommerce?: boolean
  key?: string
  slug?: string
  clientName?: string
  apiUrl?: string
}

export interface CreateClientLoginState {
  error?: string
  email?: string
  password?: string
}

function text(form: FormData, field: string): string {
  return String(form.get(field) ?? '').trim()
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

/**
 * Create a fresh tenant-scoped login without ever reusing an existing account.
 *
 * Refusing existing users is deliberate: silently adding an existing identity
 * to another organisation is exactly how accidental cross-client access starts.
 * The generated password is returned once and is never stored by Clear Advance.
 */
export async function createClientLogin(
  _previous: CreateClientLoginState | null,
  formData: FormData,
): Promise<CreateClientLoginState> {
  await requirePlatformAdmin()

  const slug = text(formData, 'org')
  const email = text(formData, 'email').toLowerCase()
  const fullName = text(formData, 'full_name')

  if (!EMAIL_RE.test(email)) return { error: 'Enter a valid client email address.' }
  if (fullName.length < 2) return { error: 'Enter the client contact name.' }

  const supabase = await createSupabaseServerClient()
  const { data: org } = await supabase
    .from('organizations')
    .select('id')
    .eq('slug', slug)
    .maybeSingle()
  if (!org) return { error: 'Unknown organisation.' }

  const password = `Ca!${randomBytes(18).toString('base64url')}`
  const admin = createSupabaseAdminClient()
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
    // The password above is one we generated and a person has just been sent it, so
    // the first sign-in must replace it. In app_metadata so the person cannot clear
    // the flag themselves (see lib/password.ts).
    app_metadata: { must_change_password: true },
  })

  if (createError || !created.user) {
    return {
      error:
        createError?.code === 'email_exists' || createError?.message.toLowerCase().includes('already')
          ? 'That email already has an account. It was not added to this client.'
          : 'The client login could not be created.',
    }
  }

  const { error: membershipError } = await admin.from('organization_members').insert({
    organization_id: org.id,
    user_id: created.user.id,
    role: 'owner',
  })

  if (membershipError) {
    // Do not leave behind an unscoped account if the tenant link fails.
    await admin.auth.admin.deleteUser(created.user.id)
    return { error: 'The client login could not be linked. Nothing was saved.' }
  }

  revalidatePath(`/admin/clients/${slug}`)
  return { email, password }
}

/**
 * The default onboarding path: one form creates the tenant, its direct Meta
 * destination, and the landing-page credential. If any later write fails, the
 * newly-created tenant is removed so an operator never lands on a mysterious
 * half-configured client.
 */
export async function createMetaClient(
  _previous: CreateMetaClientState | null,
  formData: FormData,
): Promise<CreateMetaClientState> {
  await requirePlatformAdmin()

  const name = text(formData, 'name')
  const slug = text(formData, 'slug').toLowerCase()
  let settings
  try { settings = organizationSettings(formData) } catch (error) { return { error: error instanceof Error ? error.message : 'Invalid settings.' } }
  const { currency, timezone } = settings
  const pixelId = text(formData, 'meta_pixel_id')
  const token = text(formData, 'meta_capi_token')
  const testEventCode = text(formData, 'meta_test_event_code')

  if (!name) return { error: 'Enter the client name.' }
  if (!/^[a-z0-9][a-z0-9-]{0,46}[a-z0-9]$/.test(slug)) {
    return { error: 'The workspace ID must use lowercase letters, numbers, and hyphens.' }
  }
  if (!/^[A-Z]{3}$/.test(currency)) return { error: 'Currency must be a three-letter code.' }
  if (!timezone) return { error: 'Enter the client timezone.' }
  if (!/^\d{5,30}$/.test(pixelId)) return { error: 'Enter a valid Meta Pixel ID.' }
  if (token.length < 20) return { error: 'Paste the complete Conversions API token.' }
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(testEventCode)) {
    return { error: 'Paste the Test Event Code from Meta Events Manager.' }
  }

  const key = KEY_PREFIX + randomBytes(32).toString('base64url')
  const keyHash = createHash('sha256').update(key).digest('hex')
  const supabase = await createSupabaseServerClient()
  let organizationId: string | null = null

  try {
    const { data: organization, error: organizationError } = await supabase
      .from('organizations')
      .insert({ name, slug, ...settings })
      .select('id')
      .single()

    if (organizationError) {
      return {
        error:
          organizationError.code === '23505'
            ? 'That workspace ID is already in use.'
            : 'The client could not be created.',
      }
    }
    organizationId = organization.id

    const { error: integrationError } = await supabase.from('integrations').insert({
      organization_id: organizationId,
      provider: 'meta_capi',
      meta_pixel_id: pixelId,
      meta_capi_token_encrypted: encryptSecret(token),
      meta_capi_token_hint: secretHint(token),
      meta_test_event_code: testEventCode,
      enabled: true,
      test_mode: true,
    })
    if (integrationError) throw new Error('integration_failed')

    if (settings.client_type === 'ecommerce') {
      revalidatePath('/admin')
      return { ecommerce: true, slug, clientName: name }
    }

    // api_keys intentionally has no signed-in policies. The service role is
    // used only after the platform-admin guard above and stores only the hash.
    const admin = createSupabaseAdminClient()
    const { error: keyError } = await admin.from('api_keys').insert({
      organization_id: organizationId,
      name: 'Primary landing page',
      key_prefix: key.slice(0, KEY_PREFIX.length + 6),
      key_hash: keyHash,
    })
    if (keyError) throw new Error('key_failed')

    const requestHeaders = await headers()
    const host = (requestHeaders.get('x-forwarded-host') ?? requestHeaders.get('host') ?? '')
      .split(',')[0]
      .trim()
    const forwardedProto = (requestHeaders.get('x-forwarded-proto') ?? '')
      .split(',')[0]
      .trim()
    const protocol = forwardedProto || (host.startsWith('localhost') || host.startsWith('127.') ? 'http' : 'https')

    revalidatePath('/admin')
    revalidatePath(`/admin/clients/${slug}`)
    return {
      key,
      slug,
      clientName: name,
      apiUrl: host ? `${protocol}://${host}` : '',
    }
  } catch {
    // Roll back only the tenant created by this invocation. Cascades remove its
    // integration and key hash; no existing client can be touched here.
    if (organizationId) {
      await createSupabaseAdminClient()
        .from('organizations')
        .delete()
        .eq('id', organizationId)
    }
    return { error: 'Setup could not be completed. Nothing was saved; try again.' }
  }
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
    ...organizationSettings(formData),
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

/**
 * Which conversion events this client has approved to leave the platform.
 *
 * Platform-admin only, and a deliberate act: the form lists the events one by
 * one and the sale amount needs its own confirmation. Who approved and when is
 * stamped by the database trigger (0039), not taken from the form. Events that
 * were skipped while unapproved are not replayed afterwards.
 */
export async function saveEventApproval(formData: FormData) {
  await requirePlatformAdmin()

  const slug = text(formData, 'org')
  const approved = parseApprovedEvents(formData.getAll('event').map(String))
  if (approved.includes('sale') && formData.get('confirm_sale_amount') !== 'on') {
    throw new Error('sale_amount_confirmation_required')
  }

  const supabase = await createSupabaseServerClient()
  const { data: org } = await supabase.from('organizations').select('id').eq('slug', slug).maybeSingle()
  if (!org) throw new Error('unknown_organization')

  const { data: integration } = await supabase
    .from('integrations')
    .select('id')
    .eq('organization_id', org.id)
    .maybeSingle()
  if (!integration) throw new Error('no_destination')

  const { error } = await supabase
    .from('integrations')
    .update({ approved_events: approved })
    .eq('id', integration.id)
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
    .select('id, client_type')
    .eq('slug', slug)
    .maybeSingle()
  if (!org) return { error: 'Unknown organisation.' }
  if (org.client_type === 'ecommerce') return { error: 'Ecommerce uses verified source connections, not landing-page keys.' }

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

/** Re-send this client's failed conversions now, without waiting for cron. */
export async function retryFailedDeliveries(formData: FormData) {
  await requirePlatformAdmin()

  const slug = text(formData, 'org')
  const supabase = await createSupabaseServerClient()
  const { data: org } = await supabase
    .from('organizations')
    .select('id')
    .eq('slug', slug)
    .maybeSingle()
  if (!org) throw new Error('unknown_organization')

  const admin = createSupabaseAdminClient()
  const { data: failed, error } = await admin
    .from('event_deliveries')
    .update({ next_attempt_at: new Date().toISOString() })
    .eq('organization_id', org.id)
    .eq('status', 'failed')
    .eq('permanent_failure', false)
    .select('tracking_event_id')
  if (error) throw new Error('retry_failed')

  for (const delivery of failed ?? []) {
    await dispatchTrackingEvent(delivery.tracking_event_id, admin)
  }

  revalidatePath(`/admin/clients/${slug}`)
}

/** Send this client's pending conversions now without draining another tenant's queue. */
export async function dispatchPendingDeliveries(formData: FormData) {
  await requirePlatformAdmin()

  const slug = text(formData, 'org')
  const supabase = await createSupabaseServerClient()
  const { data: org } = await supabase
    .from('organizations')
    .select('id')
    .eq('slug', slug)
    .maybeSingle()
  if (!org) throw new Error('unknown_organization')

  const admin = createSupabaseAdminClient()
  const { data: pending, error } = await admin
    .from('event_deliveries')
    .select('tracking_event_id')
    .eq('organization_id', org.id)
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(50)
  if (error) throw new Error('dispatch_pending_failed')

  for (const delivery of pending ?? []) {
    await dispatchTrackingEvent(delivery.tracking_event_id, admin)
  }

  revalidatePath(`/admin/clients/${slug}`)
}

/**
 * Delete a client's test data.
 *
 * Only rows that recorded themselves as test when they arrived - `leads.is_test`
 * and Stripe payments that were not livemode. There is no way to reach a real
 * lead or a live payment from here, which is the point: the destructive action
 * is the one that cannot be aimed at anything that matters.
 *
 * The confirmation is the client's slug rather than a yes/no, because this is
 * irreversible and the muscle memory for dismissing a dialog is very short.
 */
export async function purgeTestData(
  _previous: { message?: string; error?: string } | null,
  formData: FormData,
): Promise<{ message?: string; error?: string }> {
  await requirePlatformAdmin()

  const slug = text(formData, 'org')
  if (text(formData, 'confirm') !== slug) {
    return { error: `Type ${slug} to confirm.` }
  }

  const supabase = await createSupabaseServerClient()
  const { data: org } = await supabase
    .from('organizations')
    .select('id')
    .eq('slug', slug)
    .maybeSingle()
  if (!org) return { error: 'Unknown organisation.' }

  const { data, error } = await supabase.rpc('purge_test_data', { p_org: org.id })
  if (error) return { error: error.message }

  const row = Array.isArray(data) ? data[0] : data
  revalidatePath(`/admin/clients/${slug}`)
  revalidatePath('/admin')
  return {
    message: `Deleted ${row?.leads_deleted ?? 0} test lead(s) and ${row?.orders_deleted ?? 0} test order(s).`,
  }
}

/**
 * Erase one lead entirely, for someone exercising their right to be forgotten.
 *
 * Everything derived from them goes with it: appointments, status history,
 * sales, conversion events and their delivery rows. What it cannot do is
 * retract a conversion already accepted by Meta - that is a separate request to
 * Meta, and the caller is told so rather than left to assume.
 */
export async function eraseLead(
  _previous: { message?: string; error?: string } | null,
  formData: FormData,
): Promise<{ message?: string; error?: string }> {
  await requirePlatformAdmin()

  const slug = text(formData, 'org')
  const leadId = text(formData, 'lead_id')
  if (text(formData, 'confirm') !== 'ERASE') return { error: 'Type ERASE to confirm.' }

  const supabase = await createSupabaseServerClient()
  const { data: org } = await supabase
    .from('organizations')
    .select('id')
    .eq('slug', slug)
    .maybeSingle()
  if (!org) return { error: 'Unknown organisation.' }

  const { data, error } = await supabase.rpc('erase_lead', {
    p_lead: leadId,
    p_org: org.id,
  })
  if (error) return { error: error.message }
  if (!data) return { error: 'No such lead in this organisation.' }

  revalidatePath(`/admin/clients/${slug}`)
  revalidatePath(`/o/${slug}/leads`)
  // The record no longer exists, so staying on its page would show a stale copy
  // of the person we were just asked to forget.
  redirect(`/o/${slug}/leads?erased=1`)
}

/**
 * Delete a client and everything it owns: leads, sales, appointments, conversion
 * events and their deliveries, orders, connections, the advertising destination,
 * API keys and logins. Irreversible.
 *
 * What it cannot do is reach outside this database. Conversions already accepted
 * by Meta stay with Meta, and a landing page or shop still holding this client's
 * key will start getting 401s. The panel says so before anyone confirms.
 *
 * The confirmation is the slug, as with test data, and the database checks it
 * again against the organisation id, so a stale page cannot delete the wrong
 * client. The delete itself is one transaction: it removes everything or nothing.
 */
export async function deleteClient(
  _previous: { error?: string } | null,
  formData: FormData,
): Promise<{ error?: string }> {
  await requirePlatformAdmin()

  const slug = text(formData, 'org')
  if (text(formData, 'confirm') !== slug) return { error: `Type ${slug} to confirm.` }

  const supabase = await createSupabaseServerClient()
  const { data: org } = await supabase
    .from('organizations')
    .select('id')
    .eq('slug', slug)
    .maybeSingle()
  if (!org) return { error: 'Unknown organisation.' }

  const { data, error } = await supabase.rpc('delete_client', { p_org: org.id, p_slug: slug })
  if (error) {
    // 23503 is a foreign key refusing the delete: a table was added that this
    // function has not been taught about. Nothing was removed.
    if (error.code === '23503') {
      return {
        error:
          'This client has data the delete does not know how to remove yet. Nothing was deleted.',
      }
    }
    return { error: error.message }
  }

  // The client is gone. The database has told us which logins existed only for
  // it. One that cannot be removed now is not a reason to pretend otherwise, so
  // count the failures and say so on the next page.
  const row = Array.isArray(data) ? data[0] : data
  const orphaned: string[] = row?.orphaned_user_ids ?? []
  const admin = createSupabaseAdminClient()
  let loginsKept = 0
  for (const id of orphaned) {
    const { error: deleteError } = await admin.auth.admin.deleteUser(id)
    if (deleteError) loginsKept += 1
  }

  // Slug and counts only - never a name, email or lead.
  console.info('[admin] deleted client', { slug, logins: orphaned.length, loginsKept })

  revalidatePath('/admin')
  const notice = new URLSearchParams({ deleted: slug })
  if (loginsKept > 0) notice.set('logins_kept', String(loginsKept))
  redirect(`/admin?${notice.toString()}`)
}

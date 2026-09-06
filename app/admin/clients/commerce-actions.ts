'use server'
import { randomBytes } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { requirePlatformAdmin } from '@/lib/auth'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { encryptSecret } from '@/lib/crypto'
import { dispatchTrackingEvent } from '@/lib/delivery/dispatch'
import { organizationSettings } from '@/lib/organization-settings'

export interface CommerceState { error?: string; success?: string; secret?: string; connectionId?: string }
// A direct connection's secret is generated here and shown to the operator
// exactly once. It is stored encrypted, so there is nothing to reveal later.
const DIRECT_SECRET = () => 'cas_' + randomBytes(32).toString('base64url')
const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim()

export async function saveClientSettings(_: CommerceState | null, form: FormData): Promise<CommerceState> {
  await requirePlatformAdmin()
  const slug = text(form, 'org')
  try {
    const settings = organizationSettings(form)
    const db = await createSupabaseServerClient()
    const { error } = await db.from('organizations').update(settings).eq('slug', slug)
    if (error) return { error: 'Settings could not be saved. A connected ecommerce client must retain its client type.' }
    revalidatePath(`/admin/clients/${slug}`); revalidatePath(`/o/${slug}`, 'layout')
    return { success: 'Client settings saved.' }
  } catch (error) { return { error: error instanceof Error ? error.message : 'Settings could not be saved.' } }
}

export async function saveCommerceConnection(_: CommerceState | null, form: FormData): Promise<CommerceState> {
  await requirePlatformAdmin()
  const db = await createSupabaseServerClient()
  const slug = text(form, 'org')
  const { data: org } = await db.from('organizations').select('id, client_type').eq('slug', slug).maybeSingle()
  if (org?.client_type !== 'ecommerce') return { error: 'Select the ecommerce client type first.' }
  const { data: destination } = await db.from('integrations').select('id, provider, test_mode, meta_test_event_code').eq('organization_id', org.id).maybeSingle()
  if (destination?.provider !== 'meta_capi') return { error: 'Configure this client’s Meta destination first.' }
  const id = text(form, 'connection_id')
  const newId = text(form, 'new_connection_id')
  if (!id && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(newId)) return { error: 'Refresh this page to create a new connection.' }
  const { data: existing } = id ? await db.from('commerce_connections').select('id, livemode, provider').eq('id', id).eq('organization_id', org.id).maybeSingle() : { data: null }
  if (id && !existing) return { error: 'Connection not found.' }
  // The connector decides who owns the secret. Stripe generates it and the
  // operator pastes it; for a direct connection we generate it, because the
  // shop's backend has nothing to paste yet.
  const provider = existing?.provider ?? (text(form, 'provider') === 'direct' ? 'direct' : 'stripe')
  let secret = text(form, 'signing_secret')
  let generatedSecret: string | undefined
  if (provider === 'stripe') {
    if ((!existing || secret) && !/^whsec_[A-Za-z0-9]{16,}$/.test(secret)) return { error: 'Paste the Stripe endpoint signing secret beginning whsec_.' }
  } else if (!existing) {
    generatedSecret = DIRECT_SECRET()
    secret = generatedSecret
  } else {
    // Rotation is deliberate, never a side effect of saving another field.
    if (form.get('rotate_secret') === 'on') { generatedSecret = DIRECT_SECRET(); secret = generatedSecret }
    else secret = ''
  }
  const livemode = existing?.livemode ?? form.get('livemode') === 'on'
  const enabled = form.get('enabled') === 'on'
  if (enabled && !livemode && (!destination.test_mode || !destination.meta_test_event_code)) return { error: 'A test connection requires a Meta Test Event Code and test mode on the destination.' }
  if (enabled && livemode) {
    const { data: ready } = await db.rpc('commerce_retry_health')
    if (!ready || form.get('activation_verified') !== 'on') return { error: 'Configure Supabase retries and confirm the production verification checks before enabling live payments.' }
  }
  let source_url: string
  try { const url = new URL(text(form, 'source_url')); if (url.protocol !== 'https:' || url.username || url.password) throw new Error(); source_url = url.origin + url.pathname }
  catch { return { error: 'Enter the store’s HTTPS URL.' } }
  const name = text(form, 'name')
  if (!name || name.length > 120) return { error: 'Enter a connection name (up to 120 characters).' }
  const row = { organization_id: org.id, integration_id: destination.id, provider, name, source_url,
    livemode, enabled, consent_notice_verified: form.get('consent_notice_verified') === 'on',
    ...(secret ? { signing_secret_encrypted: encryptSecret(secret) } : {}) }
  const { error } = existing ? await db.from('commerce_connections').update(row).eq('id', existing.id).eq('organization_id', org.id)
    : await db.from('commerce_connections').insert({ ...row, id: newId })
  if (error) return { error: error.code === '23505' ? 'A connection of this kind already exists for this payment mode. Edit it below.' : 'The connection could not be saved.' }
  revalidatePath(`/admin/clients/${slug}`)
  if (generatedSecret) return { success: 'Connection saved. Copy the details below now — the secret is not shown again.', secret: generatedSecret, connectionId: existing?.id ?? newId }
  return { success: provider === 'stripe'
    ? 'Connection saved. Register its webhook URL in Stripe and verify a paid Checkout event.'
    : 'Connection saved.' }
}

export async function replayCommerceDelivery(_: CommerceState | null, form: FormData): Promise<CommerceState> {
  await requirePlatformAdmin()
  const db = await createSupabaseServerClient()
  const slug = text(form, 'org')
  const { data: org } = await db.from('organizations').select('id').eq('slug', slug).maybeSingle()
  if (!org) return { error: 'Client not found.' }
  const { data: event, error } = await db.rpc('replay_commerce_delivery', { org_id: org.id, delivery_id: text(form, 'delivery_id') })
  if (error || !event) return { error: 'This event cannot be replayed. Check consent, connection status, and the seven-day limit.' }
  try { await dispatchTrackingEvent(event) } catch { /* Durable queue and cron retain the replay. */ }
  revalidatePath(`/admin/clients/${slug}`)
  return { success: 'Replay queued with the original Meta event ID.' }
}

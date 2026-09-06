import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { decryptSecret } from '@/lib/crypto'
import { stripeOrder, verifyStripeEvent } from '@/lib/commerce/stripe'
import { directOrder, verifyDirectSignature } from '@/lib/commerce/direct'
import { dispatchTrackingEvent } from '@/lib/delivery/dispatch'

const MAX_BODY = 256 * 1024

export async function receiveCommercePurchase(request: Request, connection: string, admin: SupabaseClient, after: (work: () => Promise<void>) => void) {
  if (!/^[0-9a-f-]{36}$/i.test(connection)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const { data: source, error: sourceError } = await admin.from('commerce_connections')
    .select('id, organization_id, provider, signing_secret_encrypted, enabled, livemode, consent_notice_verified, organizations!inner(status)')
    .eq('id', connection).maybeSingle()
  if (sourceError) return NextResponse.json({ error: 'temporarily_unavailable' }, { status: 503 })
  const org = source?.organizations as unknown as { status: string } | undefined
  if (!source?.enabled || org?.status !== 'active') return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  let raw = ''
  try {
    const reader = request.body?.getReader()
    if (!reader) throw new Error('empty_body')
    const chunks: Uint8Array[] = []; let length = 0
    while (true) {
      const { done, value } = await reader.read(); if (done) break
      length += value.length
      if (length > MAX_BODY) { await reader.cancel(); return NextResponse.json({ error: 'body_too_large' }, { status: 413 }) }
      chunks.push(value)
    }
    raw = Buffer.concat(chunks).toString('utf8')
  } catch { return NextResponse.json({ error: 'invalid_body' }, { status: 400 }) }
  const secret = decryptSecret(source.signing_secret_encrypted)
  let fact
  if (source.provider === 'direct') {
    try { verifyDirectSignature(raw, request.headers.get('x-ca-signature') ?? '', secret) }
    catch { return NextResponse.json({ error: 'invalid_signature' }, { status: 400 }) }
    try { fact = directOrder(JSON.parse(raw), source.consent_notice_verified, source.livemode) }
    catch (err) {
      // The reason is returned because the caller is the client's own backend,
      // not a stranger: "unhashed_em" is the difference between a five-minute
      // fix and an afternoon of guessing.
      return NextResponse.json(
        { error: 'invalid_purchase', reason: err instanceof Error ? err.message : 'invalid' },
        { status: 422 },
      )
    }
  } else {
    let event
    try { event = verifyStripeEvent(raw, request.headers.get('stripe-signature') ?? '', secret) }
    catch { return NextResponse.json({ error: 'invalid_signature' }, { status: 400 }) }
    // This endpoint is for a client's own Stripe account, not Connect fan-out.
    if (event.livemode !== source.livemode || event.account) return NextResponse.json({ error: 'source_mismatch' }, { status: 400 })
    try { fact = stripeOrder(event, source.consent_notice_verified) }
    catch { return NextResponse.json({ error: 'invalid_purchase' }, { status: 422 }) }
    if (!fact) return NextResponse.json({ ok: true, ignored: true })
  }
  const row = { ...fact, organization_id: source.organization_id, connection_id: source.id, source_url: '' }
  const { data: inserted, error } = await admin.from('commerce_orders').insert(row).select('id, quarantine_reason').single()
  let order = inserted
  if (error?.code === '23505') {
    // Both keys are independently unique; a reused event must also match its order.
    const { data: existing } = await admin.from('commerce_orders').select('id, quarantine_reason, amount_minor, currency')
      .eq('organization_id', source.organization_id).eq('connection_id', source.id).eq('provider_order_id', fact.provider_order_id).maybeSingle()
    if (!existing || existing.amount_minor !== fact.amount_minor || existing.currency !== fact.currency) return NextResponse.json({ error: 'identity_conflict' }, { status: 409 })
    order = existing
  } else if (error) return NextResponse.json({ error: 'temporarily_unavailable' }, { status: 503 })
  if (!order) return NextResponse.json({ error: 'temporarily_unavailable' }, { status: 503 })
  if (!order.quarantine_reason) {
    const orderId = order.id
    after(async () => {
      const { data: tracking } = await admin.from('tracking_events').select('id')
        .eq('organization_id', source.organization_id).eq('commerce_order_id', orderId).maybeSingle()
      if (tracking) {
        try { await dispatchTrackingEvent(tracking.id, admin) }
        catch { console.error('[commerce] immediate delivery deferred', { organization_id: source.organization_id, order_id: orderId }) }
      }
    })
  }
  return NextResponse.json({ ok: true, deduplicated: Boolean(error), quarantined: Boolean(order.quarantine_reason) })
}

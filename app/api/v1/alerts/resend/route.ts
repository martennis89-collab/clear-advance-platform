import { NextResponse, type NextRequest } from 'next/server'
import { alertEvent, applyAlertState, type AlertDeliveryStore, type AlertState } from '@/lib/alert-delivery'
import { verifySvixSignature } from '@/lib/followups/webhook'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * Delivery events for the "ready to book" clinic alert: delivered, delayed,
 * bounced, complained, failed, opened.
 *
 * The event carries the provider's message id and nothing we need to trust
 * beyond it: the lead is found by the id we stored when we sent the alert, and
 * that row says which organisation it belongs to. An id we never issued matches
 * nothing. The same endpoint may receive events for other mail the account
 * sends (new-lead emails, patient confirmations): those ids match no alert and
 * are acknowledged and dropped.
 *
 * Unconfigured is a valid state: without ALERT_RESEND_WEBHOOK_SECRET every
 * request is refused. The lead page still shows what the provider says when it
 * is asked directly (lib/alert-delivery.ts), where the key allows that.
 *
 * Service role, because the caller is a machine with a signature, not a user.
 * Nothing about the patient is in the event or in what is logged.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function store(): AlertDeliveryStore {
  const admin = createSupabaseAdminClient()
  return {
    async find(emailId) {
      const { data } = await admin.from('leads').select('id, organization_id, clinic_alert_status').eq('clinic_alert_email_id', emailId).maybeSingle()
      return data ? { lead_id: data.id as string, organization_id: data.organization_id as string, status: (data.clinic_alert_status as AlertState | null) ?? null } : null
    },
    async save(leadId, organizationId, state, at) {
      const { error } = await admin.from('leads').update({ clinic_alert_status: state, clinic_alert_status_at: at }).eq('id', leadId).eq('organization_id', organizationId)
      if (error) throw new Error(`alert_status_not_saved:${error.code}`)
    },
  }
}

export async function POST(req: NextRequest) {
  const raw = await req.text()
  const id = req.headers.get('svix-id')
  const verified = verifySvixSignature(
    process.env.ALERT_RESEND_WEBHOOK_SECRET,
    { id, timestamp: req.headers.get('svix-timestamp'), signature: req.headers.get('svix-signature') },
    raw,
  )
  if (!verified || !id) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })

  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 })
  }
  const event = alertEvent(payload)
  // Acknowledged, so the provider does not keep retrying an event we have no use for.
  if (!event) return NextResponse.json({ ok: true, handled: false })

  try {
    // Applying the same event twice changes nothing: a state never replaces itself.
    const handled = await applyAlertState(store(), event, new Date().toISOString())
    return NextResponse.json({ ok: true, handled })
  } catch (err) {
    console.error('[booking-alert] delivery event failed', err instanceof Error ? err.message : err)
    // A 500 asks the provider to deliver it again, which is what we want.
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}

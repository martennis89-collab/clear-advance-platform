import { NextResponse, type NextRequest } from 'next/server'
import { deliveryEvent, verifySvixSignature } from '@/lib/followups/webhook'
import { providerEvent } from '@/lib/followups/worker'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * Delivery events from the mail provider: delivered, bounced, complained.
 *
 * A permanent bounce or a spam complaint puts the address on the clinic's
 * do-not-send list and stops every sequence for that person. The event carries
 * the provider's message id and nothing we need to trust beyond it: the message
 * is looked up in our own table, and that row says which clinic and which lead.
 * An id we never issued matches nothing.
 *
 * Unconfigured is a valid state: without FOLLOWUP_RESEND_WEBHOOK_SECRET every
 * request is refused, which is correct while nothing is being sent.
 *
 * Service role, because the caller is a machine with a signature, not a user.
 * Not handled here: inbound replies. Those go to the clinic's own mailbox.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const raw = await req.text()
  const id = req.headers.get('svix-id')
  const verified = verifySvixSignature(
    process.env.FOLLOWUP_RESEND_WEBHOOK_SECRET,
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
  const event = deliveryEvent(payload)
  // Acknowledged, so the provider does not keep retrying an event we have no use for.
  if (!event) return NextResponse.json({ ok: true, handled: false })

  try {
    // The svix-id is the same on every retry of one event: our idempotency key.
    const handled = await providerEvent(createSupabaseAdminClient(), { ...event, event_id: id }, new Date().toISOString())
    return NextResponse.json({ ok: true, handled })
  } catch (err) {
    console.error('[followups] webhook failed', err instanceof Error ? err.message : err)
    // A 500 asks the provider to deliver it again, which is what we want.
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}

import { NextResponse, type NextRequest } from 'next/server'
import { verifySvixSignature } from '@/lib/followups/webhook'
import { recordProviderEvent, resendEvent } from '@/lib/newsletter/dispatch'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * What the mail provider reports about newsletter messages: delivered,
 * bounced, complained, clicked, opened.
 *
 * Written for Resend's signed callbacks, since that is the provider this
 * application already talks to; if the provider decision in NEWSLETTER.md goes
 * another way this file is what changes, and `recordProviderEvent` is not.
 *
 * The event carries the provider's message id and nothing we need to trust
 * beyond it: the message is looked up in our own table, and that row says
 * which clinic it belongs to. An id we never issued matches nothing. The
 * callback's own id makes a repeated delivery of the same event a no-op.
 *
 * Unconfigured is a valid state: without NEWSLETTER_RESEND_WEBHOOK_SECRET
 * every request is refused, which is correct while nothing is being sent.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const raw = await req.text()
  const id = req.headers.get('svix-id')
  const verified = verifySvixSignature(
    process.env.NEWSLETTER_RESEND_WEBHOOK_SECRET,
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
  const event = resendEvent(payload, id)
  // Acknowledged, so the provider does not keep retrying an event we have no use for.
  if (!event) return NextResponse.json({ ok: true, handled: false })

  try {
    const outcome = await recordProviderEvent(createSupabaseAdminClient(), event)
    return NextResponse.json({ ok: true, handled: outcome === 'recorded', outcome })
  } catch (err) {
    console.error('[newsletter] webhook failed', err instanceof Error ? err.message : err)
    // A 500 asks the provider to deliver it again, which is what we want.
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}

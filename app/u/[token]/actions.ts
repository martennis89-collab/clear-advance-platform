'use server'

import { redirect } from 'next/navigation'
import { optOut } from '@/lib/followups/engine'
import { isUnsubscribeToken, leadForToken } from '@/lib/followups/unsubscribe'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * A patient pressed "unsubscribe" in a message.
 *
 * Service role, because the person has no account: what they hold is the
 * random token from their own e-mail, and it can do exactly one thing - stop
 * this clinic writing to this address. It reads nothing back about them.
 *
 * A button, not the link itself: mail scanners follow links, and a scanner must
 * not be able to opt a patient out by reading their post.
 */
export async function unsubscribe(form: FormData) {
  const token = String(form.get('token') ?? '')
  const admin = createSupabaseAdminClient()
  const found = await leadForToken(admin, token)
  if (found) {
    try {
      await optOut(admin, found.organization_id, found.lead_id, { userId: null, source: 'webhook' }, new Date().toISOString(), 'unsubscribe_link')
    } catch (err) {
      console.error('[followups] unsubscribe failed', { organization: found.organization_id, lead: found.lead_id }, err instanceof Error ? err.message : err)
      redirect(`/u/${token}?failed=1`)
    }
  }
  // The same answer whether or not the token matched: this page confirms nothing about who exists.
  redirect(`/u/${isUnsubscribeToken(token) ? token : 'x'}?done=1`)
}

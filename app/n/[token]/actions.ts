'use server'

import { redirect } from 'next/navigation'
import { setFrequencyByToken, unsubscribeByToken } from '@/lib/newsletter/dispatch'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * A subscriber pressed a button on their own page.
 *
 * Service role, because the person has no account: what they hold is the
 * random token from their own e-mail, and it opens exactly one thing - their
 * subscription to this one clinic. It reads nothing back about them, and it
 * touches no other clinic's list, even one that holds the same address.
 *
 * Buttons, not the link itself: mail scanners follow links, and a scanner must
 * not be able to unsubscribe someone by reading their post.
 */
const TOKEN = /^[0-9a-f-]{36}$/i
const safe = (token: string) => (TOKEN.test(token) ? token : 'x')

export async function unsubscribe(form: FormData) {
  const token = String(form.get('token') ?? '')
  try {
    await unsubscribeByToken(createSupabaseAdminClient(), token, new Date().toISOString())
  } catch (err) {
    console.error('[newsletter] unsubscribe failed', err instanceof Error ? err.message : err)
    redirect(`/n/${safe(token)}?failed=1`)
  }
  // The same answer whether or not the token matched: this page confirms nothing about who exists.
  redirect(`/n/${safe(token)}?done=unsubscribed`)
}

export async function changeFrequency(form: FormData) {
  const token = String(form.get('token') ?? '')
  const wanted = String(form.get('frequency') ?? '')
  const frequency = wanted === 'fortnightly' || wanted === 'paused' ? wanted : 'weekly'
  try {
    await setFrequencyByToken(createSupabaseAdminClient(), token, frequency)
  } catch (err) {
    console.error('[newsletter] preference change failed', err instanceof Error ? err.message : err)
    redirect(`/n/${safe(token)}?failed=1`)
  }
  redirect(`/n/${safe(token)}?done=${frequency}`)
}

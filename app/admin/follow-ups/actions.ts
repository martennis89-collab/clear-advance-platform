'use server'

import { revalidatePath } from 'next/cache'
import { requirePlatformAdmin } from '@/lib/auth'
import { reconcile } from '@/lib/followups/engine'
import { provisionClinic } from '@/lib/followups/library'
import { getSettings, must } from '@/lib/followups/store'
import { createSupabaseServerClient } from '@/lib/supabase/server'

/**
 * The operator's switches for patient follow-up.
 *
 * Every action re-checks requirePlatformAdmin and writes as the signed-in user,
 * so RLS and the guard trigger in migration 0034 are what actually permit it:
 * a clinic owner calling these would be refused by the database, not by this
 * file. No service role here.
 *
 * None of these switches is sufficient on its own. Mail leaves only when the
 * environment flag, the global switch, the clinic's switch and the clinic's
 * own sequence are all on, and each default is off.
 */

function text(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim()
}

/** Pause or un-pause sending for every clinic at once. */
export async function setGlobalSendingPaused(form: FormData) {
  const session = await requirePlatformAdmin()
  const db = await createSupabaseServerClient()
  await must(
    db.from('followup_global').update({ sending_paused: text(form, 'paused') === '1', updated_by: session.id, updated_at: new Date().toISOString() }).eq('id', true),
    'global switch update',
  )
  revalidatePath('/admin/follow-ups')
}

/**
 * Switch the module on or off for one clinic. Switching it on gives the clinic
 * its library (as drafts) and records where every existing lead stands,
 * without enrolling any of them: only leads that arrive afterwards are acted on.
 */
export async function setClinicModule(form: FormData) {
  const session = await requirePlatformAdmin()
  const orgId = text(form, 'organization_id')
  const enabled = text(form, 'enabled') === '1'
  const db = await createSupabaseServerClient()
  const now = new Date().toISOString()

  const current = await getSettings(db, orgId)
  if (!current) {
    if (!enabled) return
    await must(db.from('followup_settings').insert({ organization_id: orgId, enabled: true, enabled_at: now, updated_by: session.id }), 'settings write')
  } else {
    await must(
      db
        .from('followup_settings')
        // Switching the module off also switches sending off, so turning it
        // back on later cannot quietly resume mail. And switching it on again
        // starts the clock again: what arrived while it was off is history.
        .update({ enabled, enabled_at: enabled && !current.enabled ? now : current.enabled_at, ...(enabled ? {} : { sending_enabled: false }), updated_by: session.id })
        .eq('organization_id', orgId),
      'settings update',
    )
  }
  if (enabled) {
    await provisionClinic(db, orgId)
    // Record where every existing lead stands. reconcile takes 500 at a time;
    // whatever a very large clinic has left over is picked up by the next look
    // at its Today screen or the next worker run.
    for (let pass = 0; pass < 6; pass++) {
      if ((await reconcile(db, orgId, { userId: session.id, source: 'staff' }, now)) < 500) break
    }
  }
  revalidatePath('/admin/follow-ups')
}

/** Allow or forbid handing this clinic's messages to the mail provider. */
export async function setClinicSending(form: FormData) {
  const session = await requirePlatformAdmin()
  const db = await createSupabaseServerClient()
  await must(
    db.from('followup_settings').update({ sending_enabled: text(form, 'sending_enabled') === '1', updated_by: session.id }).eq('organization_id', text(form, 'organization_id')),
    'settings update',
  )
  revalidatePath('/admin/follow-ups')
}

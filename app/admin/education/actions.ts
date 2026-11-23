'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { requirePlatformAdmin } from '@/lib/auth'
import { isEmail } from '@/lib/newsletter/domain'
import { TOPICS } from '@/lib/newsletter/content'
import { NewsletterError, adoptMaster, audit, createMaster, must, mustChange, saveMaster, seedLibrary, setMasterReview, setMasterStatus, type Actor } from '@/lib/newsletter/service'
import { createSupabaseServerClient } from '@/lib/supabase/server'

/**
 * Clear Advance's side of the newsletter: the switches, the sender, who is
 * assigned to which clinic, and the library.
 *
 * Every action re-checks requirePlatformAdmin and writes as the signed-in
 * user, so row level security and the guard triggers of migration 0036 are
 * what permit it. No service role here.
 *
 * None of the switches is enough on its own. An issue reaches a patient only
 * when the environment flag, the global switch, the clinic's sending switch, a
 * verified sender, a clinician's review, the clinic's approval and a schedule
 * are all there - and a provider, which today there is not.
 */

const text = (form: FormData, name: string): string => String(form.get(name) ?? '').trim()

async function operator(): Promise<{ db: Awaited<ReturnType<typeof createSupabaseServerClient>>; actor: Actor }> {
  const session = await requirePlatformAdmin()
  return { db: await createSupabaseServerClient(), actor: { userId: session.id, source: 'agency' } }
}

/** Run one change; a refusal written for a person goes back to the page as ?error=. */
async function guarded(back: string, work: () => Promise<void>): Promise<never> {
  let error = ''
  try {
    await work()
  } catch (err) {
    if (err instanceof NewsletterError) error = err.text.en
    else {
      console.error('[newsletter] operator action failed', err instanceof Error ? err.message : err)
      error = 'That could not be saved.'
    }
  }
  revalidatePath('/admin/education', 'layout')
  redirect(error ? `${back}${back.includes('?') ? '&' : '?'}error=${encodeURIComponent(error)}` : back)
}

export async function setGlobalPaused(form: FormData) {
  const { db, actor } = await operator()
  await guarded('/admin/education', async () => {
    await mustChange(db.from('newsletter_global').update({ sending_paused: text(form, 'paused') === '1', updated_by: actor.userId, updated_at: new Date().toISOString() }).eq('id', true).select(), 'global switch update')
  })
}

/** The feature flag for one clinic. Switching it off also switches sending off, so switching it back on cannot quietly resume mail. */
export async function setClinicModule(form: FormData) {
  const { db, actor } = await operator()
  const orgId = text(form, 'organization_id')
  const enabled = text(form, 'enabled') === '1'
  await guarded('/admin/education', async () => {
    const { data: current } = await db.from('newsletter_settings').select('organization_id').eq('organization_id', orgId).maybeSingle()
    if (!current) {
      if (!enabled) return
      await must(db.from('newsletter_settings').insert({ organization_id: orgId, enabled: true, updated_by: actor.userId }), 'settings write')
    } else {
      await mustChange(db.from('newsletter_settings').update({ enabled, ...(enabled ? {} : { sending_enabled: false }), updated_by: actor.userId }).eq('organization_id', orgId).select(), 'settings update')
    }
    await audit(db, orgId, actor, enabled ? 'module.enabled' : 'module.disabled', 'settings', null)
  })
}

export async function setClinicSending(form: FormData) {
  const { db, actor } = await operator()
  const orgId = text(form, 'organization_id')
  const on = text(form, 'sending_enabled') === '1'
  await guarded('/admin/education', async () => {
    await mustChange(db.from('newsletter_settings').update({ sending_enabled: on, updated_by: actor.userId }).eq('organization_id', orgId).select(), 'settings update')
    await audit(db, orgId, actor, on ? 'sending.enabled' : 'sending.disabled', 'settings', null)
  })
}

/** Set the address newsletters are sent from. A changed address starts unverified. */
export async function setSender(form: FormData) {
  const { db, actor } = await operator()
  const orgId = text(form, 'organization_id')
  const from = text(form, 'sender_from')
  await guarded('/admin/education', async () => {
    const address = /<([^<>]+)>\s*$/.exec(from)?.[1] ?? from
    if (from && !isEmail(address.trim().toLowerCase())) {
      throw new NewsletterError({ bg: 'Форматът е „Име <адрес@домейн>“.', en: 'The format is “Name <address@domain>”.' })
    }
    await mustChange(db.from('newsletter_settings').update({ sender_from: from || null, sender_verified: false, updated_by: actor.userId }).eq('organization_id', orgId).select(), 'settings update')
    await audit(db, orgId, actor, 'sender.changed', 'settings', null)
  })
}

/** Record that the sending domain's SPF, DKIM and DMARC were checked - or that they no longer hold. */
export async function setSenderVerified(form: FormData) {
  const { db, actor } = await operator()
  const orgId = text(form, 'organization_id')
  const verified = text(form, 'verified') === '1'
  await guarded('/admin/education', async () => {
    if (verified && text(form, 'checked') !== 'yes') {
      throw new NewsletterError({ bg: 'Потвърдете, че SPF, DKIM и DMARC са проверени.', en: 'Tick the box to confirm SPF, DKIM and DMARC were checked for this domain.' })
    }
    await mustChange(db.from('newsletter_settings').update({ sender_verified: verified, updated_by: actor.userId }).eq('organization_id', orgId).select(), 'settings update')
    await audit(db, orgId, actor, verified ? 'sender.verified' : 'sender.unverified', 'settings', null)
  })
}

/** Put an agency user on a clinic's newsletter, or take them off. Without it they see none of its people. */
export async function setAssignment(form: FormData) {
  const { db, actor } = await operator()
  const orgId = text(form, 'organization_id')
  const userId = text(form, 'user_id') || actor.userId!
  const on = text(form, 'assigned') === '1'
  await guarded('/admin/education', async () => {
    if (on) {
      const { error } = await db.from('newsletter_agency_assignments').insert({ organization_id: orgId, user_id: userId })
      if (error && error.code !== '23505') throw new Error(`newsletter: assignment failed (${error.code ?? 'unknown'})`)
    } else {
      await must(db.from('newsletter_agency_assignments').delete().eq('organization_id', orgId).eq('user_id', userId), 'assignment removal')
    }
    await audit(db, orgId, actor, on ? 'agency.assigned' : 'agency.unassigned', 'user', userId)
  })
}

// ------------------------------------------------------------------ the library
export async function loadDraftLibrary() {
  const { db, actor } = await operator()
  await guarded('/admin/education/library', async () => {
    await seedLibrary(db, actor)
  })
}

/** Start a new article and open it for writing. */
export async function newArticle(form: FormData) {
  const { db, actor } = await operator()
  let id = ''
  let error = ''
  try {
    const topic = text(form, 'topic')
    id = await createMaster(db, { title: text(form, 'title'), topic: topic in TOPICS ? topic : 'oral_hygiene' }, actor)
  } catch (err) {
    if (err instanceof NewsletterError) error = err.text.en
    else {
      console.error('[newsletter] new article failed', err instanceof Error ? err.message : err)
      error = 'The article could not be created.'
    }
  }
  revalidatePath('/admin/education', 'layout')
  redirect(id ? `/admin/education/library/${id}` : `/admin/education/library?error=${encodeURIComponent(error)}`)
}

export async function saveArticle(form: FormData) {
  const { db, actor } = await operator()
  const id = text(form, 'id')
  await guarded(`/admin/education/library/${id}`, async () => {
    await saveMaster(db, id, { title: text(form, 'title'), subject: text(form, 'subject'), preview: text(form, 'preview'), body: String(form.get('body') ?? ''), disclaimer: text(form, 'disclaimer'), topic: text(form, 'topic') || undefined }, actor)
  })
}

export async function recordReview(form: FormData) {
  const { db, actor } = await operator()
  const id = text(form, 'id')
  await guarded(`/admin/education/library/${id}`, async () => {
    if (text(form, 'confirm') !== 'yes') {
      throw new NewsletterError({ bg: 'Потвърдете, че посоченият клиницист е прегледал точно този текст.', en: 'Tick the box to confirm the named clinician reviewed exactly this text.' })
    }
    await setMasterReview(db, id, { reviewer: text(form, 'reviewer'), ready: text(form, 'ready') === 'yes' }, actor, new Date().toISOString())
  })
}

export async function setArticleStatus(form: FormData) {
  const { db, actor } = await operator()
  const id = text(form, 'id')
  const status = text(form, 'status')
  await guarded(`/admin/education/library/${id}`, async () => {
    await setMasterStatus(db, id, status === 'retired' ? 'retired' : status === 'in_review' ? 'in_review' : 'draft', actor)
  })
}

/** Give one clinic - or every clinic with the module on - its copy of an article, or bring unlocked copies up to date. */
export async function giveToClinics(form: FormData) {
  const { db, actor } = await operator()
  const id = text(form, 'id')
  const target = text(form, 'organization_id')
  await guarded(`/admin/education/library/${id}`, async () => {
    const { data } = await db.from('newsletter_settings').select('organization_id, enabled').eq('enabled', true)
    const orgs = ((data ?? []) as { organization_id: string }[]).map((r) => r.organization_id).filter((o) => target === 'all' || o === target)
    if (!orgs.length) throw new NewsletterError({ bg: 'Изберете клиника с включен модул.', en: 'Choose a clinic that has the module switched on.' })
    let kept = 0
    for (const orgId of orgs) {
      try {
        await adoptMaster(db, orgId, id, actor)
      } catch (err) {
        // A clinic whose copy is already scheduled or sent keeps the text it has.
        if (err instanceof NewsletterError) kept++
        else throw err
      }
    }
    if (kept && kept === orgs.length) throw new NewsletterError({ bg: 'Изданието вече е насрочено или изпратено там и запазва текста си.', en: 'The issue is already scheduled or sent there and keeps the text it has.' })
  })
}

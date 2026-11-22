'use server'

import { revalidatePath } from 'next/cache'
import { requireOrgOperator, type OrgContext } from '@/lib/auth'
import { say } from '@/lib/followups/domain'
import {
  completeTask,
  newTask,
  optOut,
  reconcile,
  recordConsent,
  recordOutcome,
  recordReply,
  resolveReplies,
  resumeLead,
  setLeadFlag,
} from '@/lib/followups/engine'
import { draftFrom, publishTemplate, saveTemplateDraft, sendTest, setSequenceStatus } from '@/lib/followups/library'
import { HTTPS } from '@/lib/followups/templates'
import { FollowupError, getSettings, must, type Actor, type Db } from '@/lib/followups/store'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { updateAppointmentStatus, updateLeadStatus } from '../leads/actions'

/**
 * Follow-up mutations.
 *
 * Every action re-runs requireOrgOperator and then works through the signed-in
 * user's own Supabase client, so RLS decides what it may touch: a forged form
 * post naming another clinic finds no rows there. Nothing in this file uses the
 * service role.
 *
 * What the pipeline already records - attended, no-show, cancelled, lost - is
 * still written by the pipeline's own actions (../leads/actions), which this
 * file calls rather than repeats. So there stays one writer of `leads` and
 * `appointments`, and one source of conversion events.
 *
 * Nothing here sends e-mail except `sendTemplateTest`, to the signed-in person.
 */

export interface FollowupFormState {
  error?: string
  ok?: string
}

function field(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim()
}

/**
 * Run one mutation as the signed-in operator. A refusal written for the person
 * (FollowupError) comes back as text in their language; anything else is
 * logged by code and answered with one generic sentence.
 */
async function act(
  form: FormData,
  work: (c: { db: Db; context: OrgContext; orgId: string; actor: Actor; now: string }) => Promise<string | void>,
): Promise<FollowupFormState> {
  const slug = field(form, 'org')
  const context = await requireOrgOperator(slug)
  const locale = context.organization.locale
  const leadId = field(form, 'lead_id')
  try {
    const db = await createSupabaseServerClient()
    const ok = await work({
      db,
      context,
      orgId: context.organization.id,
      actor: { userId: context.session.id, source: 'staff' },
      now: new Date().toISOString(),
    })
    revalidatePath(`/o/${slug}/follow-ups`, 'layout')
    if (leadId) revalidatePath(`/o/${slug}/leads/${leadId}`)
    return ok ? { ok } : {}
  } catch (err) {
    if (err instanceof FollowupError) return { error: say(err.text, locale) }
    // The organisation and what failed. Never the form's contents.
    console.error('[followups] action failed', { organization: slug }, err instanceof Error ? err.message : err)
    return { error: locale === 'en' ? 'That could not be saved. Try again.' : 'Не успяхме да запишем това. Опитайте отново.' }
  }
}

// ------------------------------------------------------------------ outcomes
/** Proposed, deciding (and why), accepted, started - or a correction of one of those. */
export async function saveOutcome(_previous: FollowupFormState | null, form: FormData): Promise<FollowupFormState> {
  return act(form, async ({ db, orgId, actor, now }) => {
    await recordOutcome(
      db,
      orgId,
      field(form, 'lead_id'),
      {
        to: field(form, 'to'),
        reason: field(form, 'reason') || null,
        callback_on: field(form, 'callback_on') || null,
        on: field(form, 'on') || null,
        correction: field(form, 'correction') === '1',
        note: field(form, 'note'),
      },
      Number(field(form, 'version')),
      actor,
      now,
    )
  })
}

/**
 * Attended, did not attend, cancelled. The appointment is the pipeline's, so
 * its own action records it (and moves the lead, and emits what it always
 * emitted); this only makes the follow-up side notice straight away.
 */
export async function saveAttendance(_previous: FollowupFormState | null, form: FormData): Promise<FollowupFormState> {
  return act(form, async ({ db, orgId, actor, now }) => {
    await updateAppointmentStatus(form)
    await reconcile(db, orgId, actor, now, { leadId: field(form, 'lead_id') })
  })
}

/** "Not proceeding" is the pipeline's Lost. Recorded there, noticed here. */
export async function closeLead(_previous: FollowupFormState | null, form: FormData): Promise<FollowupFormState> {
  return act(form, async ({ db, orgId, actor, now }) => {
    const lost = new FormData()
    lost.set('org', field(form, 'org'))
    lost.set('lead_id', field(form, 'lead_id'))
    lost.set('status', 'lost')
    await updateLeadStatus(lost)
    await reconcile(db, orgId, actor, now, { leadId: field(form, 'lead_id') })
  })
}

// ------------------------------------------------------------------ contact
export async function saveFlag(_previous: FollowupFormState | null, form: FormData): Promise<FollowupFormState> {
  return act(form, async ({ db, orgId, actor, now }) => {
    const flag = field(form, 'flag')
    if (flag !== 'paused' && flag !== 'do_not_contact') throw new Error('unknown flag')
    await setLeadFlag(db, orgId, field(form, 'lead_id'), flag, field(form, 'value') === '1', actor, now)
  })
}

export async function saveConsent(_previous: FollowupFormState | null, form: FormData): Promise<FollowupFormState> {
  return act(form, async ({ db, orgId, actor, now }) => {
    await recordConsent(
      db,
      orgId,
      field(form, 'lead_id'),
      { purpose: field(form, 'purpose'), granted: field(form, 'granted') === '1', basis: field(form, 'basis'), evidence: field(form, 'evidence') },
      actor,
      now,
    )
  })
}

/** Replies reach the clinic's own mailbox, so a person records that one came. */
export async function saveReply(_previous: FollowupFormState | null, form: FormData): Promise<FollowupFormState> {
  return act(form, async ({ db, orgId, actor, now }) => {
    const leadId = field(form, 'lead_id')
    if (field(form, 'resolved') === '1') await resolveReplies(db, orgId, leadId, actor, now)
    else await recordReply(db, orgId, leadId, actor, now)
  })
}

export async function resumeAutomation(_previous: FollowupFormState | null, form: FormData): Promise<FollowupFormState> {
  return act(form, async ({ db, orgId, actor, now }) => {
    await resumeLead(db, orgId, field(form, 'lead_id'), actor, now)
  })
}

/** The patient asked, by phone or in person, not to be written to. */
export async function saveOptOut(_previous: FollowupFormState | null, form: FormData): Promise<FollowupFormState> {
  return act(form, async ({ db, orgId, actor, now }) => {
    await optOut(db, orgId, field(form, 'lead_id'), actor, now, 'staff')
  })
}

// ------------------------------------------------------------------ tasks
export async function closeTask(_previous: FollowupFormState | null, form: FormData): Promise<FollowupFormState> {
  return act(form, async ({ db, orgId, actor }) => {
    await completeTask(db, orgId, field(form, 'task_id'), field(form, 'status') === 'dismissed' ? 'dismissed' : 'done', actor)
  })
}

export async function addTask(_previous: FollowupFormState | null, form: FormData): Promise<FollowupFormState> {
  return act(form, async ({ db, orgId, actor }) => {
    await newTask(db, orgId, { lead_id: field(form, 'lead_id'), title: field(form, 'title'), due_on: field(form, 'due_on') }, actor)
  })
}

// ------------------------------------------------------------------ wording
export async function saveTemplate(_previous: FollowupFormState | null, form: FormData): Promise<FollowupFormState> {
  return act(form, async ({ db, context, orgId, actor, now }) => {
    const en = context.organization.locale === 'en'
    const id = field(form, 'template_id')
    const intent = field(form, 'intent')
    if (intent === 'restore_master') {
      await draftFrom(db, orgId, id, { master: true }, now)
      return en ? 'A new draft was started from the master.' : 'Започната е нова чернова от образеца.'
    }
    if (intent === 'restore_version') {
      await draftFrom(db, orgId, id, { versionId: field(form, 'version_id') }, now)
      return en ? 'A new draft was started from that version.' : 'Започната е нова чернова от тази версия.'
    }
    // Not trimmed: a body's own line breaks are part of the wording.
    await saveTemplateDraft(db, orgId, id, { subject: field(form, 'subject'), preview: field(form, 'preview'), body: String(form.get('body') ?? '') }, now)
    if (intent === 'publish') {
      if (!canPublish(context)) throw new FollowupError(OWNER_ONLY)
      await publishTemplate(db, orgId, id, actor, now)
      return en ? 'Published. New steps will use this wording.' : 'Публикувано. Новите стъпки ще използват този текст.'
    }
    if (intent === 'test') {
      const to = await sendTest(db, orgId, id, { id: context.session.id, email: context.session.email }, now)
      return en ? `A test was sent to ${to}.` : `Изпратен е тест до ${to}.`
    }
    return en ? 'Draft saved. Nothing that is live has changed.' : 'Черновата е запазена. Нищо активно не е променено.'
  })
}

const OWNER_ONLY = {
  bg: 'Само собственик на клиниката може да публикува текст или да включва поредица.',
  en: 'Only an owner of the clinic can publish wording or switch a sequence on.',
}
/** A convenience, so the refusal is a sentence. The database enforces it regardless (migration 0035). */
function canPublish(context: OrgContext): boolean {
  return Boolean(context.session.profile?.is_platform_admin || context.role === 'owner' || context.role === 'admin')
}

export async function saveSequenceStatus(_previous: FollowupFormState | null, form: FormData): Promise<FollowupFormState> {
  return act(form, async ({ db, context, orgId, actor, now }) => {
    if (!canPublish(context)) throw new FollowupError(OWNER_ONLY)
    const to = field(form, 'to')
    if (to !== 'live' && to !== 'paused' && to !== 'draft') throw new Error('unknown status')
    await setSequenceStatus(db, orgId, field(form, 'sequence_id'), to, actor, now)
  })
}

// ------------------------------------------------------------------ settings
/**
 * The clinic's own settings: pause, hours, approved purposes, contact details.
 * Whether the module exists and whether mail may leave are not on this form,
 * and the database would refuse them from here anyway.
 */
export async function saveSettings(_previous: FollowupFormState | null, form: FormData): Promise<FollowupFormState> {
  return act(form, async ({ db, context, orgId, actor, now }) => {
    if (!canPublish(context)) {
      throw new FollowupError({ bg: 'Само собственик на клиниката може да променя тези настройки.', en: 'Only an owner of the clinic can change these settings.' })
    }
    const current = await getSettings(db, orgId)
    if (!current) throw new FollowupError({ bg: 'Проследяването не е включено за тази клиника.', en: 'Follow-ups are not switched on for this clinic.' })

    const minutes = (name: string, fallback: number) => {
      const match = /^(\d{2}):(\d{2})$/.exec(field(form, name))
      return match ? Number(match[1]) * 60 + Number(match[2]) : fallback
    }
    const links: Record<string, string> = {}
    for (const key of ['website', 'booking', 'finance', 'reschedule']) {
      const value = field(form, `link_${key}`)
      if (!value) continue
      if (!HTTPS.test(value)) throw new FollowupError({ bg: 'Връзките трябва да започват с https://', en: 'Links must start with https://' })
      links[key] = value
    }
    const brand: Record<string, string> = {}
    for (const key of ['phone', 'email', 'address', 'footer']) {
      const value = field(form, `brand_${key}`).slice(0, 300)
      if (value) brand[key] = value
    }
    const color = field(form, 'brand_color')
    if (/^#[0-9a-f]{6}$/i.test(color)) brand.color = color

    await must(
      db
        .from('followup_settings')
        .update({
          paused: field(form, 'paused') === '1',
          quiet_from: minutes('quiet_from', current.quiet_from),
          quiet_to: minutes('quiet_to', current.quiet_to),
          purposes_approved: {
            service: field(form, 'purpose_service') === '1',
            follow_up: field(form, 'purpose_follow_up') === '1',
            marketing: field(form, 'purpose_marketing') === '1',
          },
          sender_name: field(form, 'sender_name').slice(0, 120) || null,
          links,
          brand,
          updated_by: actor.userId,
          updated_at: now,
        })
        .eq('organization_id', orgId),
      'settings update',
    )
    return context.organization.locale === 'en' ? 'Saved.' : 'Запазено.'
  })
}

'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { say } from '@/lib/followups/domain'
import { educationContext, type EducationContext } from '@/lib/newsletter/access'
import { hhmmToMinutes } from '@/lib/newsletter/domain'
import {
  NewsletterError,
  addSubscriber,
  approveIssue,
  cancelIssue,
  eraseSubscriber,
  importLeadsForReview,
  pauseIssue,
  recordPermission,
  reopenIssue,
  resubscribe,
  resumeIssue,
  saveClinicSettings,
  saveIssueText,
  scheduleIssue,
  setFrequency,
  stopSubscriber,
  submitForApproval,
  type Actor,
  type Db,
} from '@/lib/newsletter/service'

/**
 * What a person does to a clinic's newsletter from its screens.
 *
 * Every action works through the signed-in user's own Supabase client, so row
 * level security and the guard triggers decide what it may touch: a forged
 * form post naming another clinic finds no rows there, and a receptionist's
 * "approve" is refused by the database, not by this file. Nothing here uses
 * the service role, and nothing here sends e-mail.
 */

export interface FormState {
  error?: string
  ok?: string
}

function field(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim()
}

async function act(
  form: FormData,
  work: (c: { db: Db; context: EducationContext; orgId: string; actor: Actor; now: string }) => Promise<string | void>,
): Promise<FormState> {
  const slug = field(form, 'org')
  const context = await educationContext(slug)
  const locale = context.organization.locale
  let after: string | null = null
  try {
    const ok = await work({
      db: context.db,
      context,
      orgId: context.organization.id,
      actor: { userId: context.session.id, source: context.isAgency ? 'agency' : 'staff' },
      now: new Date().toISOString(),
    })
    revalidatePath(`/o/${slug}/education`, 'layout')
    after = field(form, 'then')
    if (!after) return ok ? { ok } : {}
  } catch (err) {
    if (err instanceof NewsletterError) return { error: say(err.text, locale) }
    // The organisation and what failed. Never the form's contents.
    console.error('[newsletter] action failed', { organization: slug }, err instanceof Error ? err.message : err)
    return { error: locale === 'en' ? 'That could not be saved. Try again.' : 'Не успяхме да запишем това. Опитайте отново.' }
  }
  // Only ever back into this clinic's own education screens.
  redirect(after.startsWith(`/o/${slug}/education`) ? after : `/o/${slug}/education`)
}

type Action = (previous: FormState | null, form: FormData) => Promise<FormState>

// ------------------------------------------------------------------ subscribers
export const addSubscriberAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor, context }) => {
    const permission = field(form, 'permission')
    const { created } = await addSubscriber(
      db,
      orgId,
      {
        email: field(form, 'email'),
        first_name: field(form, 'first_name') || null,
        permission: permission === 'opt_in' || permission === 'legal_basis_documented' ? permission : 'review_required',
        evidence: field(form, 'evidence'),
        source: 'staff',
        consent_text_version: field(form, 'consent_text_version') || null,
      },
      actor,
    )
    return created ? context.t('Добавен.', 'Added.') : context.t('Този адрес вече е в списъка; разрешението е записано.', 'That address was already on the list; the permission was recorded.')
  })

export const importForReviewAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor, context }) => {
    const added = await importLeadsForReview(db, orgId, actor)
    return context.t(`Добавени за преглед: ${added}. Никой от тях не получава бюлетина, докато не се запише разрешение.`, `Added for review: ${added}. None of them receives the newsletter until a permission is recorded.`)
  })

export const recordPermissionAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor, context }) => {
    const kind = field(form, 'permission')
    await recordPermission(db, orgId, field(form, 'subscriber_id'), { event_type: kind === 'legal_basis_documented' ? 'legal_basis_documented' : 'opt_in', evidence: field(form, 'evidence'), source: 'staff', consent_text_version: field(form, 'consent_text_version') || null }, actor)
    return context.t('Разрешението е записано.', 'The permission was recorded.')
  })

export const stopSubscriberAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor, context }) => {
    await stopSubscriber(db, orgId, field(form, 'subscriber_id'), field(form, 'reason') === 'manual' ? 'manual' : 'unsubscribed', actor)
    return context.t('Спрян. Няма да получава бюлетина.', 'Stopped. They will not receive the newsletter.')
  })

export const resubscribeAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor, now, context }) => {
    await resubscribe(db, orgId, field(form, 'subscriber_id'), field(form, 'evidence'), actor, now)
    return context.t('Абониран отново.', 'Subscribed again.')
  })

export const setFrequencyAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor }) => {
    const f = field(form, 'frequency')
    await setFrequency(db, orgId, field(form, 'subscriber_id'), f === 'fortnightly' || f === 'paused' ? f : 'weekly', actor)
  })

export const eraseSubscriberAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor }) => {
    if (field(form, 'confirm') !== 'yes') throw new NewsletterError({ bg: 'Отбележете, че разбирате, че изтриването е окончателно.', en: 'Tick the box to confirm that erasing is permanent.' })
    await eraseSubscriber(db, orgId, field(form, 'subscriber_id'), actor)
  })

// ------------------------------------------------------------------ issues
export const saveIssueTextAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor, context }) => {
    await saveIssueText(db, orgId, field(form, 'issue_id'), { intro: String(form.get('intro') ?? ''), signoff: String(form.get('signoff') ?? '') }, actor)
    return context.t('Записано. Променен текст трябва да бъде одобрен отново.', 'Saved. Changed wording has to be approved again.')
  })

export const submitIssueAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor, context }) => {
    await submitForApproval(db, orgId, field(form, 'issue_id'), actor)
    return context.t('Изпратено за одобрение.', 'Sent for approval.')
  })

export const approveIssueAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor, context }) => {
    if (field(form, 'read') !== 'yes') throw new NewsletterError({ bg: 'Отбележете, че сте прочели тази версия.', en: 'Tick the box to confirm you have read this version.' })
    await approveIssue(db, orgId, field(form, 'issue_id'), Number(field(form, 'version')), actor)
    return context.t('Одобрено. Изберете дата и час.', 'Approved. Now choose a date and time.')
  })

export const scheduleIssueAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor, now, context }) => {
    const local = field(form, 'local')
    await scheduleIssue(db, orgId, field(form, 'issue_id'), local || null, actor, now)
    return context.t('Насрочено. Нищо не се изпраща преди този час, и само ако изпращането е включено.', 'Scheduled. Nothing is sent before that time, and only if sending is switched on.')
  })

export const pauseIssueAction: Action = async (_p, form) => act(form, async ({ db, orgId, actor }) => pauseIssue(db, orgId, field(form, 'issue_id'), actor))
export const resumeIssueAction: Action = async (_p, form) => act(form, async ({ db, orgId, actor, now }) => resumeIssue(db, orgId, field(form, 'issue_id'), actor, now))
export const cancelIssueAction: Action = async (_p, form) => act(form, async ({ db, orgId, actor }) => cancelIssue(db, orgId, field(form, 'issue_id'), actor))
export const reopenIssueAction: Action = async (_p, form) => act(form, async ({ db, orgId, actor }) => reopenIssue(db, orgId, field(form, 'issue_id'), actor))

// ------------------------------------------------------------------ settings
export const saveScheduleAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor, context }) => {
    const minutes = hhmmToMinutes(field(form, 'time'))
    const weekday = Number(field(form, 'weekday'))
    if (minutes === null || !(weekday >= 1 && weekday <= 7)) throw new NewsletterError({ bg: 'Изберете ден и час.', en: 'Choose a day and a time.' })
    await saveClinicSettings(db, orgId, { weekday, send_minutes: minutes }, actor)
    return context.t('Записано. Вече насрочените издания запазват своя час.', 'Saved. Issues already scheduled keep their time.')
  })

export const saveBrandAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor, context }) => {
    await saveClinicSettings(
      db,
      orgId,
      {
        sender_reply_to: field(form, 'reply_to') || null,
        click_tracking: field(form, 'click_tracking') === 'on',
        brand: {
          phone: field(form, 'phone') || undefined,
          website: field(form, 'website') || undefined,
          address: field(form, 'address') || undefined,
          color: field(form, 'color') || undefined,
          footer: field(form, 'footer') || undefined,
          signoff: String(form.get('signoff') ?? '').trim() || undefined,
        },
      },
      actor,
    )
    return context.t('Записано.', 'Saved.')
  })

export const saveApprovalPolicyAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor, context }) => {
    const delegated = field(form, 'approval_policy') === 'delegated'
    await saveClinicSettings(db, orgId, { approval_policy: delegated ? 'delegated' : 'clinic', delegation_note: delegated ? field(form, 'delegation_note') : null }, actor)
    return context.t('Записано.', 'Saved.')
  })

export const setPausedAction: Action = async (_p, form) =>
  act(form, async ({ db, orgId, actor, context }) => {
    const paused = field(form, 'paused') === '1'
    await saveClinicSettings(db, orgId, { paused }, actor)
    return paused ? context.t('Бюлетинът е на пауза. Нищо не се изпраща.', 'The newsletter is paused. Nothing is sent.') : context.t('Паузата е свалена.', 'The pause is lifted.')
  })

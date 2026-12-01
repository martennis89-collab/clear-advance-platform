/**
 * The follow-up worker: drains the outbox.
 *
 * One rule above all: when anything is unclear, nothing is sent. A step that
 * comes due is claimed (a second worker finds nothing to claim), checked again
 * against the lead's state at this moment, rendered from the template version
 * pinned when it was scheduled, stored word for word, and handed to the
 * provider once. The idempotency key is unique in the outbox, in the message
 * table and at the provider, so a retry after a timeout reuses the stored
 * message and cannot become a second e-mail.
 *
 * Runs with the service-role client: there is no user in a scheduled job. Every
 * query is therefore scoped by the organization_id of the step being handled.
 *
 * Logs counts and ids. Never a name, an address, a subject or a body.
 */
import { needsOutcome, localDate } from './domain'
import { reconcile, react, scheduleFrom, stepsOf, type SequenceVersionRow } from './engine'
import { dressing, tagValues } from './library'
import { emailProvider, sendingEnabledInEnv, type EmailProvider } from './provider'
import { nextAllowed, sendBlockedBy, taskTitle, type SkipCode } from './sequences'
import { renderHash, renderTemplate } from './templates'
import {
  SYSTEM,
  addTask,
  getOrg,
  getSettings,
  globalPaused,
  insertOnce,
  isSuppressed,
  leadContact,
  loadState,
  logEvent,
  must,
  permissionsOf,
  suppress,
  type Actor,
  type Db,
  type OrgInfo,
  type Settings,
} from './store'

export interface RunResult {
  reconciled: number
  sent: number
  tasks: number
  skipped: number
  deferred: number
  failed: number
  retried: number
}

export interface RunOptions {
  now?: string
  batch?: number
  /** Injected by tests. In production: the real provider, or null when sending is off. */
  provider?: EmailProvider | null
  /** Injected by tests. In production: FOLLOWUP_SENDING === 'true'. */
  envOn?: boolean
}

interface ActionRow {
  id: string
  organization_id: string
  enrolment_id: string
  lead_id: string
  step_index: number
  kind: string
  template_version_id: string | null
  due_at: string
  attempts: number
  idem_key: string
}
interface MessageRow {
  id: string
  to_address: string
  from_address: string
  reply_to: string | null
  subject: string
  body_html: string
  body_text: string
  state: string
  provider_id: string | null
}

const MAX_ATTEMPTS = 3
const WEBHOOK: Actor = { userId: null, source: 'webhook' }

/**
 * Notice what changed, then do what is due. Safe to call as often as a
 * scheduler likes, and from two places at once.
 */
export async function runDue(db: Db, o: RunOptions = {}): Promise<RunResult> {
  const now = o.now ?? new Date().toISOString()
  const envOn = o.envOn ?? sendingEnabledInEnv()
  const provider = o.provider === undefined ? emailProvider() : o.provider
  const result: RunResult = { reconciled: 0, sent: 0, tasks: 0, skipped: 0, deferred: 0, failed: 0, retried: 0 }

  // Stages change in code that does not know this module exists. Catch up first,
  // so a step is never judged against yesterday's picture of the lead.
  const enabled = await must<{ organization_id: string }[]>(db.from('followup_settings').select('*').eq('enabled', true), 'settings read')
  for (const { organization_id } of enabled ?? []) {
    try {
      result.reconciled += await reconcile(db, organization_id, SYSTEM, now)
    } catch (err) {
      // One clinic's trouble must not hold up every other clinic's tasks.
      console.error('[followups] reconcile failed', { organization: organization_id }, err instanceof Error ? err.message : err)
    }
  }

  const paused = await globalPaused(db)
  const { data: claimed, error } = await db.rpc('claim_followup_actions', { p_now: now, batch_size: o.batch ?? 50 })
  if (error) throw new Error(`followups: claim failed (${error.code ?? 'unknown'})`)

  const settingsByOrg = new Map<string, Settings | null>()
  const orgById = new Map<string, OrgInfo>()
  for (const action of (claimed ?? []) as ActionRow[]) {
    const orgId = action.organization_id
    try {
      if (!settingsByOrg.has(orgId)) settingsByOrg.set(orgId, await getSettings(db, orgId))
      if (!orgById.has(orgId)) orgById.set(orgId, await getOrg(db, orgId))
      await handle(db, action, { now, envOn, provider, paused, settings: settingsByOrg.get(orgId) ?? null, org: orgById.get(orgId)!, result })
    } catch (err) {
      // Left claimed: claim_followup_actions takes it again after fifteen
      // minutes, and the idempotency key keeps that from sending twice.
      console.error('[followups] step failed', { organization: orgId, action: action.id }, err instanceof Error ? err.message : err)
    }
  }
  return result
}

async function handle(
  db: Db,
  action: ActionRow,
  c: { now: string; envOn: boolean; provider: EmailProvider | null; paused: boolean; settings: Settings | null; org: OrgInfo; result: RunResult },
): Promise<void> {
  const orgId = action.organization_id
  const { now, settings, org, result } = c
  const update = (patch: Record<string, unknown>) =>
    must(db.from('followup_actions').update(patch).eq('organization_id', orgId).eq('id', action.id), 'action update')
  const one = <T>(table: string, id: string) =>
    must<T>(db.from(table).select('*').eq('organization_id', orgId).eq('id', id).maybeSingle(), `${table} read`)

  const enrolment = await one<{ id: string; lead_id: string; sequence_id: string; version_id: string; status: string; anchor_at: string }>('followup_enrolments', action.enrolment_id)
  const row = await loadState(db, orgId, action.lead_id)
  if (!enrolment || !row) {
    await update({ status: 'skipped', skip_reason: 'not_enrolled' satisfies SkipCode, done_at: now })
    result.skipped++
    return
  }
  // Paused for this lead: the step waits for a person to resume it.
  if (enrolment.status === 'paused') {
    await update({ status: 'scheduled', claimed_at: null })
    return
  }
  const sequence = await one<{ id: string; key: string; purpose: string; status: string }>('followup_sequences', enrolment.sequence_id)
  const version = await one<SequenceVersionRow>('followup_sequence_versions', enrolment.version_id)
  const step = version ? stepsOf(version).steps[action.step_index] : undefined
  const exits = version?.exits ?? []

  const finish = async (status: string, reason: SkipCode | null, next = true) => {
    await update({ status, skip_reason: reason, done_at: now })
    if (!next || !version) return
    const fresh = await one<typeof enrolment>('followup_enrolments', enrolment.id)
    if (fresh?.status === 'active') await scheduleFrom(db, orgId, fresh, version, action.step_index + 1, row, now)
  }
  const today = localDate(now, org.timezone)
  // The lead has left this journey for good and the reaction that should have
  // said so never ran (it is not transactional with the change that caused it).
  // Close the enrolment here, so the remaining steps are not each scheduled
  // only to be refused in turn.
  const leave = async (reason: SkipCode) => {
    await must(
      db.from('followup_enrolments').update({ status: 'stopped', stop_reason: `guard:${reason}`, updated_at: now }).eq('organization_id', orgId).eq('id', enrolment.id).eq('status', 'active'),
      'enrolment stop',
    )
    await finish('skipped', reason, false)
  }

  if (!sequence || !version || !step) {
    await finish('skipped', 'step_gone', false)
    result.skipped++
    return
  }

  if (step.kind === 'task') {
    // A task is work for the clinic, not contact with the patient, so pauses
    // on sending do not stop it. A lead that has moved on does.
    if (enrolment.status !== 'active' || exits.includes(row.stage) || row.do_not_contact) {
      await leave('moved_on')
      result.skipped++
      return
    }
    await addTask(db, orgId, { lead_id: action.lead_id, kind: step.task_kind ?? 'human_follow_up', title: taskTitle(step.title ?? 'Проследяване', org.locale), due_on: today, origin: `sequence:${sequence.key}`, origin_key: `act:${action.idem_key}` })
    await finish('done', null)
    result.tasks++
    return
  }

  // Quiet hours hold a message until morning; they are not a reason to drop it.
  const quietFrom = settings?.quiet_from ?? 1200
  const quietTo = settings?.quiet_to ?? 540
  const allowedAt = nextAllowed(now, org.timezone, quietFrom, quietTo)
  if (allowedAt !== now) {
    await update({ status: 'scheduled', due_at: allowedAt, claimed_at: null })
    result.deferred++
    return
  }

  const contact = await leadContact(db, orgId, action.lead_id)
  const templateVersion = action.template_version_id
    ? await one<{ id: string; number: number; subject: string; preview: string; body: string; status: string }>('followup_template_versions', action.template_version_id)
    : null
  const followup = row.followup_id ? await one<{ unsubscribe_token: string }>('lead_followups', row.followup_id) : null
  const rendered = templateVersion
    ? renderTemplate(templateVersion, tagValues(org, settings, row, contact, followup?.unsubscribe_token ?? null), dressing(settings))
    : null
  const openReplies = await must<{ id: string }[]>(
    db.from('followup_inbound').select('*').eq('organization_id', orgId).eq('lead_id', action.lead_id).eq('status', 'open').limit(1),
    'reply read',
  )
  const permissions = await permissionsOf(db, orgId, row)

  const blocked: SkipCode | null =
    sendBlockedBy({
      envOn: c.envOn,
      globalPause: c.paused,
      orgSending: settings?.sending_enabled === true,
      clinicPaused: settings?.paused !== false,
      hasProvider: !!c.provider,
      hasSender: !!org.patient_email_from,
      purpose: sequence.purpose,
      purposeApproved: settings?.purposes_approved[sequence.purpose] === true,
      sequenceLive: sequence.status === 'live',
      enrolmentActive: enrolment.status === 'active',
      state: row,
      needsOutcome: needsOutcome(row, now),
      exits,
      permission: permissions[sequence.purpose] === true,
      suppressed: await isSuppressed(db, orgId, contact?.email),
      hasAddress: !!contact?.email,
      templatePublished: !!templateVersion && templateVersion.status !== 'draft',
      missingTags: rendered?.missing ?? [],
      replyWaiting: !!openReplies?.length,
    }) ?? (!rendered || !templateVersion ? 'no_published_template' : null)

  if (blocked || !rendered || !templateVersion || !contact?.email || !c.provider || !org.patient_email_from) {
    const why: SkipCode = blocked ?? 'no_published_template'
    // Two reasons are a person's to resolve, so they become a task. The tag
    // names say what is missing; they are field names, not patient data.
    if (why === 'missing_tags') {
      await addTask(db, orgId, { lead_id: action.lead_id, kind: 'missing_data', title: taskTitle('Съобщение не беше изпратено: липсват данни', org.locale), detail: (rendered?.missing ?? []).join(', '), due_on: today, origin: `sequence:${sequence.key}`, origin_key: `skip:${action.idem_key}` })
    } else if (why === 'no_permission') {
      await addTask(db, orgId, { lead_id: action.lead_id, kind: 'review', title: taskTitle('Съобщение не беше изпратено: няма записано съгласие', org.locale), due_on: today, origin: `sequence:${sequence.key}`, origin_key: `skip:${action.idem_key}` })
    }
    await logEvent(db, orgId, action.lead_id, 'not_sent', SYSTEM, { detail: { sequence: sequence.key, reason: why }, idem: `not_sent:${action.idem_key}` })
    if (why === 'moved_on' || why === 'do_not_contact' || why === 'not_enrolled') await leave(why)
    else await finish('skipped', why)
    result.skipped++
    return
  }

  // The exact words are stored before anything is handed to the provider; a
  // retry finds and reuses them, so what was approved is what goes, once.
  const key = action.idem_key
  const stored = () => must<MessageRow>(db.from('followup_messages').select('*').eq('organization_id', orgId).eq('idem_key', key).maybeSingle(), 'message read')
  let message = await stored()
  if (!message) {
    await insertOnce(
      db,
      'followup_messages',
      {
        organization_id: orgId,
        lead_id: action.lead_id,
        action_id: action.id,
        purpose: sequence.purpose,
        template_version_id: templateVersion.id,
        to_address: contact.email,
        from_address: org.patient_email_from,
        reply_to: org.patient_email_reply_to,
        subject: rendered.subject,
        body_html: rendered.html,
        body_text: rendered.text,
        render_hash: renderHash(rendered),
        provider: c.provider.id,
        idem_key: key,
      },
      'message write',
    )
    message = await stored()
  }
  if (!message) throw new Error('followups: message was not stored')
  if (message.state !== 'queued') {
    // A previous run got as far as the provider and died before closing the step.
    await finish('sent', null)
    return
  }

  try {
    const sent = await c.provider.send(
      { to: message.to_address, from: message.from_address, reply_to: message.reply_to, subject: message.subject, html: message.body_html, text: message.body_text },
      key,
    )
    await must(db.from('followup_messages').update({ state: 'sent', provider_id: sent.provider_id }).eq('organization_id', orgId).eq('id', message.id), 'message update')
    await logEvent(db, orgId, action.lead_id, 'message', SYSTEM, { detail: { sequence: sequence.key, template_version: templateVersion.number }, idem: `message:${key}` })
    await finish('sent', null)
    result.sent++
  } catch (err) {
    const attempts = action.attempts + 1
    console.error('[followups] provider failed', { organization: org.slug, action: action.id, attempts }, err instanceof Error ? err.message : err)
    if (attempts >= MAX_ATTEMPTS) {
      await must(db.from('followup_messages').update({ state: 'failed' }).eq('organization_id', orgId).eq('id', message.id), 'message update')
      await update({ attempts })
      await addTask(db, orgId, { lead_id: action.lead_id, kind: 'review', title: taskTitle('Съобщение не можа да бъде доставено след три опита', org.locale), due_on: today, origin: `sequence:${sequence.key}`, origin_key: `fail:${key}` })
      await finish('failed', 'provider_failed', false)
      result.failed++
    } else {
      // Ten minutes, then twenty. Inside the provider's 24-hour key window.
      await update({ status: 'scheduled', attempts, claimed_at: null, due_at: new Date(Date.parse(now) + 5 * 60_000 * 2 ** attempts).toISOString() })
      result.retried++
    }
  }
}

/**
 * A delivery event from the provider. Recorded once per event id, so a webhook
 * delivered twice or out of order changes nothing the second time. A permanent
 * bounce or a complaint suppresses the address and stops every sequence.
 * Returns false when the message is not ours or the event was already seen.
 */
export async function providerEvent(db: Db, i: { provider_id: string; kind: 'delivered' | 'bounced' | 'complained'; event_id: string }, nowIso: string): Promise<boolean> {
  const messages = await must<{ id: string; organization_id: string; lead_id: string | null; to_address: string; state: string }[]>(
    db.from('followup_messages').select('*').eq('provider_id', i.provider_id).limit(1),
    'message read',
  )
  const message = messages?.[0]
  if (!message) return false
  const orgId = message.organization_id
  const fresh = await insertOnce(db, 'followup_message_events', { organization_id: orgId, message_id: message.id, kind: i.kind, provider_event_id: i.event_id }, 'message event write')
  if (!fresh) return false
  // A late "delivered" must not hide a bounce or a complaint that came first.
  if (message.state !== 'bounced' && message.state !== 'complained') {
    await must(db.from('followup_messages').update({ state: i.kind }).eq('organization_id', orgId).eq('id', message.id), 'message update')
  }
  if (i.kind !== 'delivered' && message.lead_id) {
    await suppress(db, orgId, { address: message.to_address, reason: i.kind === 'bounced' ? 'hard_bounce' : 'complaint', lead_id: message.lead_id, source: 'provider' })
    const row = await loadState(db, orgId, message.lead_id)
    if (row) {
      await logEvent(db, orgId, message.lead_id, i.kind, WEBHOOK, { idem: `provider:${i.event_id}` })
      await react(db, orgId, row, 'bounce', WEBHOOK, nowIso)
    }
  }
  return true
}

/**
 * The follow-up engine: noticing that a lead moved, and deciding what that
 * starts and what it stops.
 *
 * It never changes the pipeline. Stages change where they always did - the lead
 * page, the appointment triggers, the outcomes API - and none of that code
 * knows this module exists. Instead `reconcile` compares each lead's current
 * stage (the view) with the stage it last acted on (`last_stage`) and reacts to
 * the difference. It is run when a clinic opens the follow-up screen and by the
 * worker, and running it twice does nothing the second time.
 *
 * What makes this safe is not that a reaction always runs. Several writes here
 * cannot be one transaction, and a reaction can be late. The safety is in the
 * worker: every send is checked again against the lead's state at that moment
 * (sequences.ts, sendBlockedBy). A reaction that never ran costs a message that
 * was not sent, never one that should not have been.
 */
import { CLOSED, addDays, applyOutcome, isPurpose, localDate, needsOutcome, type Outcome } from './domain'
import { stepApplies, taskTitle, type SeqStep } from './sequences'
import {
  FollowupError,
  NOT_FOUND,
  STALE,
  addTask,
  closeTasks,
  getOrg,
  getSettings,
  insertOnce,
  leadContact,
  loadState,
  logEvent,
  must,
  suppress,
  type Actor,
  type Db,
  type StateRow,
} from './store'

interface EnrolmentRow {
  id: string
  lead_id: string
  sequence_id: string
  version_id: string
  status: string
  anchor_at: string
}
interface SequenceRow {
  id: string
  key: string
  purpose: string
  trigger: string
  status: string
  live_version_id: string | null
}
export interface SequenceVersionRow {
  id: string
  sequence_id: string
  number: number
  steps: { steps?: SeqStep[]; reasons?: string[] } | null
  exits: string[] | null
  status: string
}
export const stepsOf = (v: Pick<SequenceVersionRow, 'steps'>): { steps: SeqStep[]; reasons: string[] } => ({
  steps: v.steps?.steps ?? [],
  reasons: v.steps?.reasons ?? [],
})

/** Things that can happen to a lead besides reaching a stage. */
export type Happening =
  | 'do_not_contact'
  | 'paused'
  | 'resumed'
  | 'reply'
  | 'opt_out'
  | 'bounce'
  | 'consent_withdrawn'
  | 'marketing_opt_in'

const DAY_MS = 86_400_000

// ------------------------------------------------------------------ enrolment
async function stopEnrolment(db: Db, orgId: string, e: EnrolmentRow, reason: string, status: 'stopped' | 'paused', nowIso: string) {
  await must(
    db.from('followup_enrolments').update({ status, stop_reason: reason, updated_at: nowIso }).eq('organization_id', orgId).eq('id', e.id),
    'enrolment stop',
  )
  if (status === 'stopped') {
    await must(
      db
        .from('followup_actions')
        .update({ status: 'cancelled', skip_reason: reason, done_at: nowIso })
        .eq('organization_id', orgId)
        .eq('enrolment_id', e.id)
        .in('status', ['scheduled', 'claimed']),
      'action cancel',
    )
  }
}

/**
 * Schedule the next step of an enrolment that applies to the lead's recorded
 * reason. The template version is pinned now: a later edit does not reach
 * someone already on their way.
 */
export async function scheduleFrom(db: Db, orgId: string, e: EnrolmentRow, v: SequenceVersionRow, from: number, row: StateRow, nowIso: string) {
  const { steps } = stepsOf(v)
  for (let i = from; i < steps.length; i++) {
    const step = steps[i]
    if (!stepApplies(step, row.reason)) continue
    let dueAt = Date.parse(e.anchor_at) + step.delay_days * DAY_MS
    if (step.before_appointment) {
      // A reminder counts back from the appointment. With no appointment time,
      // or one too close to count back from, there is nothing to remind about.
      if (!row.appointment_at) continue
      dueAt = Date.parse(row.appointment_at) - step.delay_days * DAY_MS
      if (dueAt <= Date.parse(e.anchor_at)) continue
    }
    let templateVersionId: string | null = null
    if (step.kind === 'send') {
      const templates = await must<{ published_version_id: string | null; status: string }[]>(
        db.from('followup_templates').select('*').eq('organization_id', orgId).eq('key', step.template_key ?? ''),
        'template read',
      )
      templateVersionId = templates?.find((t) => t.status === 'active')?.published_version_id ?? null
    }
    await insertOnce(
      db,
      'followup_actions',
      {
        organization_id: orgId,
        enrolment_id: e.id,
        lead_id: e.lead_id,
        step_index: i,
        kind: step.kind,
        template_version_id: templateVersionId,
        due_at: new Date(dueAt).toISOString(),
        idem_key: `${e.id}:${i}`,
      },
      'action write',
    )
    return
  }
  await must(
    db.from('followup_enrolments').update({ status: 'completed', updated_at: nowIso }).eq('organization_id', orgId).eq('id', e.id),
    'enrolment complete',
  )
}

/**
 * React to something that happened to a lead. First stop or pause what no
 * longer fits; then, when a live sequence is triggered, enrol the lead once.
 * An unconfirmed outcome, a pause, a waiting reply or "do not contact" never
 * enrols anyone.
 */
export async function react(
  db: Db,
  orgId: string,
  row: StateRow,
  what: string,
  actor: Actor,
  nowIso: string,
  o: { correction?: boolean; purpose?: string } = {},
): Promise<void> {
  const open = await must<EnrolmentRow[]>(
    db.from('followup_enrolments').select('*').eq('organization_id', orgId).eq('lead_id', row.lead_id).in('status', ['active', 'paused']),
    'enrolment read',
  )
  for (const e of open ?? []) {
    const version = await must<SequenceVersionRow>(
      db.from('followup_sequence_versions').select('*').eq('organization_id', orgId).eq('id', e.version_id).maybeSingle(),
      'sequence version read',
    )
    const exits = version?.exits ?? []
    if (what === 'do_not_contact' || what === 'opt_out' || what === 'bounce') {
      await stopEnrolment(db, orgId, e, what, 'stopped', nowIso)
    } else if (what === 'consent_withdrawn') {
      const sequence = await must<SequenceRow>(
        db.from('followup_sequences').select('*').eq('organization_id', orgId).eq('id', e.sequence_id).maybeSingle(),
        'sequence read',
      )
      if (!o.purpose || sequence?.purpose === o.purpose) await stopEnrolment(db, orgId, e, what, 'stopped', nowIso)
    } else if (o.correction) {
      await stopEnrolment(db, orgId, e, 'corrected', 'stopped', nowIso)
    } else if (CLOSED.includes(row.stage) || exits.includes(row.stage)) {
      await stopEnrolment(db, orgId, e, `moved:${row.stage}`, 'stopped', nowIso)
    } else if (what === 'reply' || what === 'paused') {
      if (e.status === 'active') await stopEnrolment(db, orgId, e, what, 'paused', nowIso)
    } else if (what === 'resumed' && e.status === 'paused' && !row.awaiting_staff && !row.paused) {
      await must(
        db.from('followup_enrolments').update({ status: 'active', stop_reason: null, updated_at: nowIso }).eq('organization_id', orgId).eq('id', e.id),
        'enrolment resume',
      )
    }
  }

  const triggers: string[] = []
  if (['new_enquiry', 'consultation_booked', 'consultation_no_show', 'decision_pending', 'treatment_accepted', 'marketing_opt_in'].includes(what)) {
    triggers.push(what)
  }
  if (what === 'decision_pending' && row.callback_on) triggers.push('callback_date')
  if (!triggers.length) return
  if (row.do_not_contact || row.paused || row.awaiting_staff || row.outcome_unconfirmed || needsOutcome(row, nowIso)) return

  for (const trigger of triggers) {
    const live = await must<SequenceRow[]>(
      db.from('followup_sequences').select('*').eq('organization_id', orgId).eq('status', 'live').eq('trigger', trigger),
      'sequence read',
    )
    const candidates: { sequence: SequenceRow; version: SequenceVersionRow }[] = []
    for (const sequence of live ?? []) {
      if (!sequence.live_version_id) continue
      const version = await must<SequenceVersionRow>(
        db.from('followup_sequence_versions').select('*').eq('organization_id', orgId).eq('id', sequence.live_version_id).maybeSingle(),
        'sequence version read',
      )
      if (version) candidates.push({ sequence, version })
    }
    // A sequence written for a particular reason takes the lead instead of the
    // general one, so nobody receives both.
    const special = candidates.some((c) => stepsOf(c.version).reasons.includes(row.reason ?? ''))
    // What the clinic records itself (a reason, a date) can be recorded again
    // with a different answer, and each recording is a new cause; the version
    // of the follow-up row tells them apart. What the pipeline reports is told
    // apart by the appointment it concerns.
    const recordedByClinic = ['decision_pending', 'callback_date', 'treatment_accepted', 'marketing_opt_in'].includes(trigger)
    for (const { sequence, version } of candidates) {
      const only = stepsOf(version).reasons
      if (only.length ? !only.includes(row.reason ?? '') : special) continue

      // The same cause seen again enrols nobody twice.
      const entryKey = [sequence.id, row.lead_id, trigger, row.appointment_id ?? '', row.appointment_at ?? '', row.reason ?? '', row.callback_on ?? '', recordedByClinic ? row.version : ''].join(':')
      const existing = await must<{ id: string }>(
        db.from('followup_enrolments').select('*').eq('organization_id', orgId).eq('entry_key', entryKey).maybeSingle(),
        'enrolment read',
      )
      if (existing) continue

      // A new cause replaces whatever the same trigger started before, in this
      // sequence or a sibling: a lead whose reason changed from "unknown" to
      // "finance" leaves the general journey when it enters the financial one.
      const siblings = await must<{ id: string }[]>(
        db.from('followup_sequences').select('*').eq('organization_id', orgId).eq('trigger', trigger),
        'sequence read',
      )
      const siblingIds = new Set((siblings ?? []).map((s) => s.id))
      const stillOpen = await must<EnrolmentRow[]>(
        db.from('followup_enrolments').select('*').eq('organization_id', orgId).eq('lead_id', row.lead_id).in('status', ['active', 'paused']),
        'enrolment read',
      )
      for (const e of stillOpen ?? []) {
        if (siblingIds.has(e.sequence_id)) await stopEnrolment(db, orgId, e, 'replaced', 'stopped', nowIso)
      }

      // "Contact me on the 14th" counts from the morning of the 14th, not from now.
      const anchor = trigger === 'callback_date' && row.callback_on ? `${row.callback_on}T07:00:00.000Z` : nowIso
      const created = await insertOnce(
        db,
        'followup_enrolments',
        { organization_id: orgId, lead_id: row.lead_id, sequence_id: sequence.id, version_id: version.id, entry_key: entryKey, anchor_at: anchor },
        'enrolment write',
      )
      if (!created) continue
      const enrolment = await must<EnrolmentRow>(
        db.from('followup_enrolments').select('*').eq('organization_id', orgId).eq('entry_key', entryKey).maybeSingle(),
        'enrolment read',
      )
      if (!enrolment) continue
      await logEvent(db, orgId, row.lead_id, 'enrolled', actor, { detail: { sequence: sequence.key } })
      await scheduleFrom(db, orgId, enrolment, version, 0, row, nowIso)
    }
  }
}

// ------------------------------------------------------------------ reconciliation
/**
 * Bring one lead's follow-up row up to date with where the lead now stands,
 * and do what that change implies. `force` is for a change the follow-up module
 * made itself (a new reason does not change the stage, but it does change which
 * sequence applies).
 */
async function syncLead(
  db: Db,
  orgId: string,
  row: StateRow,
  actor: Actor,
  nowIso: string,
  ctx: { enabledAt: string | null; today: string; locale: string },
  o: { force?: boolean; correction?: boolean } = {},
): Promise<void> {
  if (!row.followup_id) {
    // First sight of this lead. A lead that arrived before the module was
    // switched on is recorded where it stands and nothing more: a clinic that
    // enables follow-ups must not have its whole history enrolled. A lead that
    // arrived since is acted on at whatever stage it has already reached - it
    // may have been booked before anyone looked.
    const created = await insertOnce(db, 'lead_followups', { organization_id: orgId, lead_id: row.lead_id, last_stage: row.stage, last_appointment_id: row.appointment_id }, 'follow-up write')
    if (!created) return
    await logEvent(db, orgId, row.lead_id, 'tracked', actor, { to: row.stage, idem: `tracked:${row.lead_id}` })
    const arrivedAfter = !!ctx.enabledAt && Date.parse(row.lead_created_at) >= Date.parse(ctx.enabledAt)
    if (arrivedAfter) await react(db, orgId, { ...row, version: 1 }, row.stage, actor, nowIso)
    return
  }
  const changed = row.stage !== row.last_stage
  // `stage_changed` is also true when only the appointment is a different one.
  if (!changed && !row.stage_changed && !o.force) return

  const staleFlag = row.outcome_unconfirmed && !needsOutcome(row, nowIso)
  // Claim the change: only the caller whose version still matches acts on it.
  const claimed = await must<{ id: string }[]>(
    db
      .from('lead_followups')
      .update({ last_stage: row.stage, last_appointment_id: row.appointment_id, version: row.version + 1, updated_at: nowIso, ...(staleFlag ? { outcome_unconfirmed: false } : {}) })
      .eq('organization_id', orgId)
      .eq('id', row.followup_id)
      .eq('version', row.version)
      .select('*'),
    'follow-up update',
  )
  if (!claimed?.length) return
  const current: StateRow = { ...row, last_stage: row.stage, version: row.version + 1, outcome_unconfirmed: staleFlag ? false : row.outcome_unconfirmed }

  if (changed && !o.force) {
    await logEvent(db, orgId, row.lead_id, 'stage', actor, {
      from: row.last_stage,
      to: row.stage,
      detail: { observed: true },
      idem: `stage:${row.lead_id}:${current.version}`,
    })
  }

  // Only the appointment is a different one. That matters while the lead is
  // waiting for a consultation (the reminder belongs to the new time) and not
  // afterwards: a check-up booked for someone who is still deciding must not
  // start their follow-up again from day one.
  if (!changed && !o.force && row.stage !== 'consultation_booked') return

  // An outcome was given: the question to the clinic is answered.
  if (row.stage !== 'consultation_booked') await closeTasks(db, orgId, row.lead_id, 'done', actor, 'record_outcome')
  if (row.stage === 'consultation_no_show') {
    await addTask(db, orgId, { lead_id: row.lead_id, kind: 'callback', title: taskTitle('Обаждане за нов час за консултация', ctx.locale), due_on: addDays(ctx.today, 2), origin: 'no_show', origin_key: `noshow:${row.appointment_id ?? row.lead_id}` })
  }
  if (row.stage === 'decision_pending' && row.callback_on) {
    await addTask(db, orgId, { lead_id: row.lead_id, kind: 'callback', title: taskTitle('Свържете се с пациента на датата, която е поискал', ctx.locale), due_on: row.callback_on, origin: 'callback', origin_key: `cb:${row.lead_id}:${row.callback_on}` })
  }
  if (row.stage === 'treatment_accepted') {
    await addTask(db, orgId, { lead_id: row.lead_id, kind: 'readiness', title: taskTitle('Уговорете дата за начало с пациента', ctx.locale), due_on: addDays(ctx.today, 3), origin: 'accepted', origin_key: `acc:${row.lead_id}:${row.accepted_on ?? 'sale'}` })
  }
  if (CLOSED.includes(row.stage)) await closeTasks(db, orgId, row.lead_id, 'dismissed', actor)

  await react(db, orgId, current, row.stage, actor, nowIso, { correction: o.correction })
}

/**
 * Notice what changed in one organisation and act on it. Also the sweep: a
 * consultation whose time passed with no outcome becomes "not confirmed" and a
 * task for the clinic. It never enrols anyone in anything.
 *
 * Returns how many leads it touched. Does nothing while the module is off.
 */
export async function reconcile(db: Db, orgId: string, actor: Actor, nowIso: string, o: { leadId?: string } = {}): Promise<number> {
  const settings = await getSettings(db, orgId)
  if (!settings?.enabled) return 0
  const org = await getOrg(db, orgId)
  const ctx = { enabledAt: settings.enabled_at, today: localDate(nowIso, org.timezone), locale: org.locale }
  let touched = 0

  const base = () => db.from('followup_lead_state').select('*').eq('organization_id', orgId)
  const changed = await must<StateRow[]>(
    o.leadId ? base().eq('lead_id', o.leadId) : base().eq('stage_changed', true).limit(500),
    'state read',
  )
  // A clinic's history, seen for the first time when the module is switched
  // on, is only recorded - so it is recorded in bulk, two statements for a few
  // hundred leads instead of two each. If any of them was written meanwhile by
  // someone else the bulk insert is refused as a whole and they go one by one.
  const historic = (changed ?? []).filter(
    (row) => !row.followup_id && !(ctx.enabledAt && Date.parse(row.lead_created_at) >= Date.parse(ctx.enabledAt)),
  )
  let recordedInBulk = new Set<string>()
  if (historic.length > 1) {
    const { error } = await db.from('lead_followups').insert(
      historic.map((row) => ({ organization_id: orgId, lead_id: row.lead_id, last_stage: row.stage, last_appointment_id: row.appointment_id })),
    )
    if (!error) {
      recordedInBulk = new Set(historic.map((row) => row.lead_id))
      await must(
        db.from('followup_events').insert(
          historic.map((row) => ({ organization_id: orgId, lead_id: row.lead_id, kind: 'tracked', to_stage: row.stage, detail: {}, actor_user_id: actor.userId, source: actor.source, idem_key: `tracked:${row.lead_id}` })),
        ),
        'event write',
      )
      touched += historic.length
    }
  }
  for (const row of changed ?? []) {
    if (!row.stage_changed || recordedInBulk.has(row.lead_id)) continue
    await syncLead(db, orgId, row, actor, nowIso, ctx)
    touched++
  }

  let due = base().eq('stage', 'consultation_booked').eq('appointment_status', 'scheduled').eq('outcome_unconfirmed', false).lt('appointment_at', nowIso)
  if (o.leadId) due = due.eq('lead_id', o.leadId)
  for (const row of (await must<StateRow[]>(due.limit(500), 'state read')) ?? []) {
    if (!row.followup_id || !row.appointment_id) continue
    await must(
      db.from('lead_followups').update({ outcome_unconfirmed: true, updated_at: nowIso }).eq('organization_id', orgId).eq('id', row.followup_id),
      'follow-up update',
    )
    await addTask(db, orgId, { lead_id: row.lead_id, kind: 'record_outcome', title: taskTitle('Отбележете какво се случи на консултацията', ctx.locale), due_on: ctx.today, origin: 'sweep', origin_key: `outcome:${row.appointment_id}` })
    await logEvent(db, orgId, row.lead_id, 'outcome_unconfirmed', actor, { idem: `unconfirmed:${row.appointment_id}` })
    touched++
  }

  // The flag is a record that the clinic was asked. Once the facts say the
  // question is answered, it comes off.
  let flagged = base().eq('outcome_unconfirmed', true)
  if (o.leadId) flagged = flagged.eq('lead_id', o.leadId)
  for (const row of (await must<StateRow[]>(flagged.limit(500), 'state read')) ?? []) {
    if (!row.followup_id || needsOutcome(row, nowIso)) continue
    await must(
      db.from('lead_followups').update({ outcome_unconfirmed: false, updated_at: nowIso }).eq('organization_id', orgId).eq('id', row.followup_id),
      'follow-up update',
    )
    await closeTasks(db, orgId, row.lead_id, 'done', actor, 'record_outcome')
  }
  return touched
}

/** The lead's row, created on first use. Refuses while the module is off. */
async function tracked(db: Db, orgId: string, leadId: string, actor: Actor, nowIso: string): Promise<{ row: StateRow; today: string; locale: string }> {
  const settings = await getSettings(db, orgId)
  if (!settings?.enabled) {
    throw new FollowupError({ bg: 'Проследяването не е включено за тази клиника.', en: 'Follow-ups are not switched on for this clinic.' })
  }
  await reconcile(db, orgId, actor, nowIso, { leadId })
  const row = await loadState(db, orgId, leadId)
  if (!row?.followup_id) throw new FollowupError(NOT_FOUND)
  const org = await getOrg(db, orgId)
  return { row, today: localDate(nowIso, org.timezone), locale: org.locale }
}

// ------------------------------------------------------------------ what staff record
/**
 * Record what came of a consultation: proposed, deciding and why, accepted,
 * started - or a correction of one of those. Refused when someone else changed
 * the lead in the meantime. Returns the new version.
 */
export async function recordOutcome(db: Db, orgId: string, leadId: string, move: Outcome, version: number, actor: Actor, nowIso: string): Promise<number> {
  const { row, today, locale } = await tracked(db, orgId, leadId, actor, nowIso)
  if (row.version !== version) throw new FollowupError(STALE)
  const result = applyOutcome(row, move, today)
  if ('error' in result) throw new FollowupError(result.error)

  const updated = await must<{ id: string }[]>(
    db
      .from('lead_followups')
      .update({ ...result.patch, version: row.version + 1, updated_at: nowIso })
      .eq('organization_id', orgId)
      .eq('id', row.followup_id!)
      .eq('version', row.version)
      .select('*'),
    'follow-up update',
  )
  if (!updated?.length) throw new FollowupError(STALE)

  await logEvent(db, orgId, leadId, move.correction ? 'correction' : 'outcome', actor, {
    from: row.stage,
    to: move.to,
    detail: { reason: result.patch.reason, callback_on: result.patch.callback_on, ...(move.correction ? { note: (move.note ?? '').trim().slice(0, 300) } : {}) },
    on: move.on || today,
  })

  const after = await loadState(db, orgId, leadId)
  if (!after) throw new FollowupError(NOT_FOUND)
  const settings = await getSettings(db, orgId)
  await syncLead(db, orgId, after, actor, nowIso, { enabledAt: settings?.enabled_at ?? null, today, locale }, { force: true, correction: !!move.correction })
  return (await loadState(db, orgId, leadId))?.version ?? after.version
}

/** Pause follow-ups for a lead, or stop contacting them altogether. Both stop automation at once. */
export async function setLeadFlag(db: Db, orgId: string, leadId: string, flag: 'paused' | 'do_not_contact', value: boolean, actor: Actor, nowIso: string): Promise<void> {
  const { row } = await tracked(db, orgId, leadId, actor, nowIso)
  await must(
    db.from('lead_followups').update({ [flag]: value, version: row.version + 1, updated_at: nowIso }).eq('organization_id', orgId).eq('id', row.followup_id!),
    'follow-up update',
  )
  await logEvent(db, orgId, leadId, 'flag', actor, { detail: { flag, value } })
  if (flag === 'do_not_contact' && value) {
    const contact = await leadContact(db, orgId, leadId)
    if (contact?.email) await suppress(db, orgId, { address: contact.email, reason: 'manual', lead_id: leadId, source: actor.source })
  }
  const after = { ...row, [flag]: value }
  await react(db, orgId, after, value ? flag : 'resumed', actor, nowIso)
}

/**
 * Record a permission or its withdrawal. Withdrawing stops the sequences of
 * that purpose; granting marketing is the only way into a marketing sequence.
 */
export async function recordConsent(
  db: Db,
  orgId: string,
  leadId: string,
  i: { purpose: string; granted: boolean; basis: string; evidence?: string },
  actor: Actor,
  nowIso: string,
): Promise<void> {
  if (!isPurpose(i.purpose)) throw new FollowupError({ bg: 'Изберете вида съобщения.', en: 'Choose the kind of message.' })
  if (i.basis.trim().length < 3) {
    throw new FollowupError({ bg: 'Опишете основанието: на какво се е съгласил човекът и как.', en: 'Say on what basis: what the person agreed to, and how.' })
  }
  const { row } = await tracked(db, orgId, leadId, actor, nowIso)
  await must(
    db.from('followup_consents').insert({
      organization_id: orgId,
      lead_id: leadId,
      purpose: i.purpose,
      granted: i.granted,
      basis: i.basis.trim().slice(0, 120),
      evidence: (i.evidence ?? '').trim().slice(0, 500) || null,
      source: actor.source,
      recorded_by: actor.userId,
    }),
    'consent write',
  )
  await logEvent(db, orgId, leadId, 'consent', actor, { detail: { purpose: i.purpose, granted: i.granted } })
  if (!i.granted) await react(db, orgId, row, 'consent_withdrawn', actor, nowIso, { purpose: i.purpose })
  else if (i.purpose === 'marketing') await react(db, orgId, row, 'marketing_opt_in', actor, nowIso)
}

/**
 * The patient answered. Automation pauses at once and a person takes over.
 * Recorded once per provider id, so a webhook delivered twice counts once.
 * Returns false when it was already recorded.
 */
export async function recordReply(db: Db, orgId: string, leadId: string, actor: Actor, nowIso: string, providerId?: string | null): Promise<boolean> {
  const { row, today, locale } = await tracked(db, orgId, leadId, actor, nowIso)
  const created = await insertOnce(
    db,
    'followup_inbound',
    { organization_id: orgId, lead_id: leadId, source: actor.source === 'webhook' ? 'webhook' : 'staff', provider_id: providerId ?? null, recorded_by: actor.userId, received_at: nowIso },
    'reply write',
  )
  if (!created) return false
  await must(
    db.from('lead_followups').update({ awaiting_staff: true, updated_at: nowIso }).eq('organization_id', orgId).eq('id', row.followup_id!),
    'follow-up update',
  )
  await addTask(db, orgId, { lead_id: leadId, kind: 'reply', title: taskTitle('Отговорете на съобщението на пациента', locale), due_on: today, origin: 'reply', origin_key: `reply:${leadId}:${nowIso}`, owner_user_id: row.owner_user_id })
  await logEvent(db, orgId, leadId, 'reply', actor)
  await react(db, orgId, { ...row, awaiting_staff: true }, 'reply', actor, nowIso)
  return true
}

/** A person has answered the patient. Paused sequences stay paused until staff resume them. */
export async function resolveReplies(db: Db, orgId: string, leadId: string, actor: Actor, nowIso: string): Promise<void> {
  const { row } = await tracked(db, orgId, leadId, actor, nowIso)
  await must(
    db.from('followup_inbound').update({ status: 'resolved', resolved_by: actor.userId, resolved_at: nowIso }).eq('organization_id', orgId).eq('lead_id', leadId).eq('status', 'open'),
    'reply resolve',
  )
  await must(
    db.from('lead_followups').update({ awaiting_staff: false, updated_at: nowIso }).eq('organization_id', orgId).eq('id', row.followup_id!),
    'follow-up update',
  )
  await closeTasks(db, orgId, leadId, 'done', actor, 'reply')
  await logEvent(db, orgId, leadId, 'reply_resolved', actor)
}

/** Staff decide that automation may continue for this lead after a reply or a pause. */
export async function resumeLead(db: Db, orgId: string, leadId: string, actor: Actor, nowIso: string): Promise<void> {
  const { row } = await tracked(db, orgId, leadId, actor, nowIso)
  if (row.awaiting_staff) {
    throw new FollowupError({ bg: 'Първо отговорете на съобщението на пациента или го затворете.', en: "Answer or close the patient's message first." })
  }
  if (row.paused) {
    await must(
      db.from('lead_followups').update({ paused: false, version: row.version + 1, updated_at: nowIso }).eq('organization_id', orgId).eq('id', row.followup_id!),
      'follow-up update',
    )
  }
  await logEvent(db, orgId, leadId, 'resumed', actor)
  await react(db, orgId, { ...row, paused: false }, 'resumed', actor, nowIso)
}

/**
 * The patient opted out: follow-up and marketing permission withdrawn, the
 * address suppressed, every sequence stopped. Service messages about an
 * appointment they asked for are stopped too, by the suppression.
 */
export async function optOut(db: Db, orgId: string, leadId: string, actor: Actor, nowIso: string, source: 'staff' | 'unsubscribe_link' | 'webhook'): Promise<void> {
  const row = await loadState(db, orgId, leadId)
  if (!row) throw new FollowupError(NOT_FOUND)
  for (const purpose of ['follow_up', 'marketing']) {
    await must(
      db.from('followup_consents').insert({ organization_id: orgId, lead_id: leadId, purpose, granted: false, basis: 'opt_out', source, recorded_by: actor.userId }),
      'consent write',
    )
  }
  const contact = await leadContact(db, orgId, leadId)
  if (contact?.email) await suppress(db, orgId, { address: contact.email, reason: 'opt_out', lead_id: leadId, source })
  await logEvent(db, orgId, leadId, 'opt_out', actor)
  await react(db, orgId, row, 'opt_out', actor, nowIso)
}

// ------------------------------------------------------------------ tasks
export async function completeTask(db: Db, orgId: string, taskId: string, status: 'done' | 'dismissed', actor: Actor): Promise<void> {
  await must(
    db.from('followup_tasks').update({ status, done_by: actor.userId, done_at: new Date().toISOString() }).eq('organization_id', orgId).eq('id', taskId).eq('status', 'open'),
    'task close',
  )
}

export async function newTask(db: Db, orgId: string, i: { lead_id: string; title: string; due_on: string }, actor: Actor): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.due_on)) throw new FollowupError({ bg: 'Въведете дата във вида ГГГГ-ММ-ДД.', en: 'Use a date in the form YYYY-MM-DD.' })
  if (i.title.trim().length < 3) throw new FollowupError({ bg: 'Опишете какво трябва да се направи.', en: 'Say what has to be done.' })
  await addTask(db, orgId, { lead_id: i.lead_id, kind: 'human_follow_up', title: i.title.trim(), due_on: i.due_on, origin: 'staff', owner_user_id: actor.userId })
}

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  FU_REASONS,
  FU_STAGES,
  FU_TASK_KINDS,
  applyOutcome,
  counts,
  needsOutcome,
  todaySection,
  type LeadState,
} from '../lib/followups/domain.ts'
import { optOut, reconcile, recordConsent, recordOutcome, recordReply, resolveReplies, resumeLead, setLeadFlag } from '../lib/followups/engine.ts'
import { draftFrom, listSequences, listTemplates, provisionClinic, publishTemplate, saveTemplateDraft, sendTest, setSequenceStatus } from '../lib/followups/library.ts'
import { emailProvider, sendingEnabledInEnv } from '../lib/followups/provider.ts'
import { MASTER_SEQUENCES, SKIP_LABELS, TASK_TITLES, cleanSteps, masterSteps, taskTitle, inQuietHours, nextAllowed, sendBlockedBy, type SendFacts } from '../lib/followups/sequences.ts'
import { MASTER_TEMPLATES, MASTER_TEXT_EN, SAMPLE_VALUES, masterText, renderTemplate, templateErrors } from '../lib/followups/templates.ts'
import { FollowupError, addressHash, type Actor } from '../lib/followups/store.ts'
import { providerEvent, runDue } from '../lib/followups/worker.ts'
import {
  FakeProvider,
  NOW,
  appointmentStatus,
  at,
  attended,
  book,
  clinic,
  database,
  followupClient,
  goLive,
  lead,
  rows,
  setGlobalPause,
  type Clinic,
} from './followup-harness.mts'

/**
 * The follow-up module: the rules on their own, then the scenarios that decide
 * whether a patient gets a message they should not. Ported from the preview's
 * tests/followup.test.ts; the scenarios run against the real migrations with a
 * fake provider and synthetic people. No e-mail leaves this process.
 */

const state = (over: Partial<LeadState> = {}): LeadState => ({
  stage: 'consultation_attended', lead_status: 'attended', reason: null, callback_on: null, accepted_on: null, started_on: null,
  outcome_unconfirmed: false, paused: false, do_not_contact: false, awaiting_staff: false, appointment_at: at(-1), appointment_status: 'attended', ...over,
})
const TODAY = '2026-11-23'

// ---------------------------------------------------------------- the rules
test('the path from a consultation to a confirmed start, with the dates the clinic records', () => {
  let s = state()
  const step = (to: string, extra: Record<string, unknown> = {}, stage = to) => {
    const r = applyOutcome(s, { to, ...extra }, TODAY)
    assert.ok('patch' in r, `${to} is allowed`)
    s = { ...s, ...r.patch, stage }
    return r.patch
  }
  assert.equal(step('treatment_proposed').post_stage, 'treatment_proposed')
  const pending = step('decision_pending', { reason: 'finance', callback_on: '2026-12-01' })
  assert.deepEqual([pending.post_stage, pending.reason, pending.callback_on], ['decision_pending', 'finance', '2026-12-01'])
  // A new reason for someone still deciding is a new answer, not a repeat.
  assert.equal(step('decision_pending', { reason: 'timing' }).callback_on, null)
  const accepted = step('treatment_accepted', { on: '2026-11-20' })
  assert.deepEqual([accepted.accepted_on, accepted.started_on, accepted.reason], ['2026-11-20', null, null])
  assert.deepEqual(step('treatment_started', { on: '2026-11-22' }).started_on, '2026-11-22')
})

test('an outcome needs a consultation first; a reason is required; a start cannot be recorded in advance', () => {
  for (const stage of ['new_enquiry', 'contacted', 'consultation_booked', 'consultation_no_show', 'closed_not_proceeding']) {
    assert.ok('error' in applyOutcome(state({ stage }), { to: 'treatment_proposed' }, TODAY), stage)
  }
  assert.ok('error' in applyOutcome(state(), { to: 'decision_pending' }, TODAY))
  assert.ok('error' in applyOutcome(state(), { to: 'decision_pending', reason: 'made_up' }, TODAY))
  assert.ok('patch' in applyOutcome(state(), { to: 'decision_pending', reason: 'unknown' }, TODAY), '"unknown" is a valid answer')
  assert.ok('error' in applyOutcome(state(), { to: 'decision_pending', reason: 'timing', callback_on: '2026-11-01' }, TODAY))
  assert.ok('error' in applyOutcome(state(), { to: 'treatment_started', on: '2026-12-24' }, TODAY))
  assert.ok('error' in applyOutcome(state(), { to: 'no_such_stage' }, TODAY))
})

test('a step back is refused; a correction is allowed but must say why; a sale cannot be contradicted', () => {
  const accepted = state({ stage: 'treatment_accepted', accepted_on: '2026-11-20' })
  assert.ok('error' in applyOutcome(accepted, { to: 'decision_pending', reason: 'finance' }, TODAY))
  assert.ok('error' in applyOutcome(accepted, { to: 'decision_pending', reason: 'finance', correction: true, note: ' ' }, TODAY))
  const fixed = applyOutcome(accepted, { to: 'decision_pending', reason: 'finance', correction: true, note: 'Отбелязано по грешка' }, TODAY)
  assert.ok('patch' in fixed)
  assert.equal(fixed.patch.accepted_on, null, 'the correction takes the acceptance with it')

  const started = state({ stage: 'treatment_started', accepted_on: '2026-11-20', started_on: '2026-11-22' })
  const undone = applyOutcome(started, { to: 'treatment_accepted', correction: true, note: 'Началото е отложено' }, TODAY)
  assert.ok('patch' in undone)
  assert.equal(undone.patch.started_on, null)

  const sold = state({ stage: 'treatment_accepted', lead_status: 'won' })
  assert.ok('error' in applyOutcome(sold, { to: 'consultation_attended', correction: true, note: 'Грешен запис' }, TODAY))
  assert.ok('patch' in applyOutcome(sold, { to: 'treatment_started' }, TODAY))
})

test('an outcome nobody recorded is “not confirmed” - its own number, never “did not start”', () => {
  const booked = state({ stage: 'consultation_booked', lead_status: 'booked', appointment_status: 'scheduled' })
  assert.equal(needsOutcome({ ...booked, appointment_at: at(-1) }, NOW), true)
  assert.equal(needsOutcome({ ...booked, appointment_at: at(1) }, NOW), false)
  assert.equal(needsOutcome({ ...booked, appointment_at: at(-1), appointment_status: 'no_show', stage: 'consultation_no_show' }, NOW), false)
  assert.equal(todaySection({ ...booked, appointment_at: at(-1) }, { openTasksDue: false, nowIso: NOW, sinceDate: '2026-10-24' }), 'outcome')

  const tally = counts([
    { ...booked, appointment_at: at(-1) },
    { ...booked, appointment_at: at(2) },
    state({ stage: 'treatment_accepted', accepted_on: '2026-11-20' }),
    state({ stage: 'treatment_started', accepted_on: '2026-11-01', started_on: '2026-11-10' }),
  ], NOW)
  assert.deepEqual([tally.booked, tally.unconfirmed, tally.accepted, tally.started], [2, 1, 1, 1])
  // Someone who accepted and has no start date is waiting for a confirmation, and is shown as that.
  assert.equal(todaySection(state({ stage: 'treatment_accepted' }), { openTasksDue: false, nowIso: NOW, sinceDate: '2026-10-24' }), 'accepted')
  // "Do not contact" takes a lead off the working list, unless a treatment is under way.
  assert.equal(todaySection(state({ stage: 'decision_pending', do_not_contact: true }), { openTasksDue: true, nowIso: NOW, sinceDate: '2026-10-24' }), null)
})

test('every stage, reason, task and skip reason is written in Bulgarian and in English', () => {
  for (const item of [...FU_STAGES, ...FU_REASONS, ...FU_TASK_KINDS]) {
    assert.ok(item.bg.length > 2 && item.en.length > 2, item.key)
    assert.match(item.bg, /[а-яА-Я]/, `${item.key} is in Cyrillic`)
  }
  for (const [code, label] of Object.entries(SKIP_LABELS)) assert.ok(label.bg && label.en, code)
})

test('the master library: thirteen Bulgarian templates that pass their own rules', () => {
  assert.equal(MASTER_TEMPLATES.length, 13)
  for (const m of MASTER_TEMPLATES) {
    assert.deepEqual(templateErrors(m, m.purpose), [], m.key)
    assert.deepEqual(renderTemplate(m, SAMPLE_VALUES).missing, [], m.key)
    assert.match(m.body, /[а-я]/)
  }
})

test('a tag is personalised from the contact; a missing name falls back to a greeting without it', () => {
  const template = MASTER_TEMPLATES.find((m) => m.key === 'post_consultation_checkin')!
  const named = renderTemplate(template, { ...SAMPLE_VALUES, 'patient.first_name': 'Иван', 'clinic.name': 'Клиника Пример' })
  assert.match(named.text, /^Здравейте, Иван,/)
  assert.equal(named.subject, 'Благодарим Ви, че посетихте Клиника Пример')
  const anonymous = renderTemplate(template, { ...SAMPLE_VALUES, 'patient.first_name': '' })
  assert.match(anonymous.text, /^Здравейте,\n/)
  assert.deepEqual(anonymous.missing, [])
})

test('an appointment time is never made up: without it the message is blocked', () => {
  const template = MASTER_TEMPLATES.find((m) => m.key === 'appointment_reminder')!
  const { 'appointment.date': _date, 'appointment.time': _time, ...rest } = SAMPLE_VALUES
  void _date, _time
  assert.deepEqual(renderTemplate(template, rest).missing.sort(), ['appointment.date', 'appointment.time'])
})

test('publishing rules: unknown tags, treatment names in the subject, HTML, typed links, marketing without unsubscribe', () => {
  const ok = { subject: 'Тема на съобщението', preview: '', body: 'Здравейте, {{patient.first_name}}, това е достатъчно дълъг текст.' }
  const errors = (t: Partial<typeof ok>, purpose = 'service') => templateErrors({ ...ok, ...t }, purpose).map((e) => e.en)
  assert.deepEqual(errors({}), [])
  assert.match(errors({ body: `${ok.body} {{patient.diagnosis}}` })[0], /is not a tag/)
  assert.match(errors({ body: `${ok.body} {{clinic.name` })[0], /not closed/)
  assert.match(errors({ subject: 'Вашият {{service.display_name}}' })[0], /names a treatment/)
  assert.match(errors({ body: `${ok.body} <b>сега</b>` })[0], /HTML is not allowed/)
  assert.match(errors({ body: `${ok.body} https://evil.example` })[0], /Do not type web addresses/)
  assert.match(errors({}, 'marketing')[0], /unsubscribe/)
  assert.match(errors({ subject: '' })[0], /subject/)
  // The same refusals, in the language the clinic reads.
  assert.match(templateErrors({ ...ok, subject: '' }, 'service')[0].bg, /тема/i)
})

test('nothing a patient or a clinic typed can become markup, and a link is only ever https', () => {
  const template = { subject: 'Здравейте, {{patient.first_name}}', preview: '', body: 'Здравейте, {{patient.first_name}},\n\nСайт: {{clinic.website_url}}\n\n{{clinic.name}} & екип' }
  const hostile = renderTemplate(template, {
    'patient.first_name': '<img src=x onerror=alert(1)>',
    'clinic.name': '"><script>alert(1)</script>',
    'clinic.website_url': 'javascript:alert(1)',
  })
  assert.ok(!hostile.html.includes('<img'), 'a name is escaped')
  assert.ok(!hostile.html.includes('<script'), 'a clinic name is escaped')
  assert.ok(!hostile.html.includes('javascript:'), 'a non-https link is dropped')
  assert.deepEqual(hostile.missing, ['clinic.website_url'], 'and reported, so the message is not sent')
  assert.ok(hostile.html.includes('&amp; екип'), 'the author’s own text is escaped too')

  const safe = renderTemplate(template, { 'patient.first_name': 'Мария', 'clinic.name': 'Клиника', 'clinic.website_url': 'https://clinic.example.test/a?b=1&c=2' })
  assert.ok(safe.html.includes('<a href="https://clinic.example.test/a?b=1&amp;c=2"'))
  assert.equal(safe.missing.length, 0)
})

test('everything in order: sent. Anything unclear: not sent, with the reason - and every switch defaults to no', () => {
  const ok: SendFacts = {
    envOn: true, globalPause: false, orgSending: true, clinicPaused: false, hasProvider: true, hasSender: true, purpose: 'follow_up', purposeApproved: true,
    sequenceLive: true, enrolmentActive: true, state: state({ stage: 'decision_pending' }), needsOutcome: false, exits: ['treatment_accepted'], permission: true,
    suppressed: false, hasAddress: true, templatePublished: true, missingTags: [], replyWaiting: false,
  }
  assert.equal(sendBlockedBy(ok), null)
  const cases: [Partial<SendFacts>, string][] = [
    [{ envOn: false }, 'env_off'],
    [{ globalPause: true }, 'global_pause'],
    [{ orgSending: false }, 'org_sending_off'],
    [{ clinicPaused: true }, 'clinic_paused'],
    [{ hasProvider: false }, 'no_provider'],
    [{ hasSender: false }, 'no_sender'],
    [{ purposeApproved: false }, 'purpose_not_approved'],
    [{ purpose: 'newsletter' }, 'purpose_not_approved'],
    [{ sequenceLive: false }, 'sequence_not_live'],
    [{ enrolmentActive: false }, 'not_enrolled'],
    [{ state: state({ stage: 'decision_pending', do_not_contact: true }) }, 'do_not_contact'],
    [{ state: state({ stage: 'decision_pending', paused: true }) }, 'lead_paused'],
    [{ state: state({ stage: 'decision_pending', outcome_unconfirmed: true }) }, 'outcome_unconfirmed'],
    [{ needsOutcome: true }, 'outcome_unconfirmed'],
    [{ state: state({ stage: 'treatment_accepted' }) }, 'moved_on'],
    [{ replyWaiting: true }, 'reply_waiting'],
    [{ state: state({ stage: 'decision_pending', awaiting_staff: true }) }, 'reply_waiting'],
    [{ hasAddress: false }, 'no_address'],
    [{ suppressed: true }, 'suppressed'],
    [{ permission: false }, 'no_permission'],
    [{ templatePublished: false }, 'no_published_template'],
    [{ missingTags: ['clinic.phone'] }, 'missing_tags'],
  ]
  for (const [change, expected] of cases) assert.equal(sendBlockedBy({ ...ok, ...change }), expected)
  // The switches come first: with sending off, nothing about the lead is even considered.
  assert.equal(sendBlockedBy({ ...ok, envOn: false, permission: false, suppressed: true }), 'env_off')
})

test('with nothing configured there is no provider and no sending: the environment default is off', () => {
  assert.equal(process.env.FOLLOWUP_SENDING, undefined, 'the test run itself has sending off')
  assert.equal(sendingEnabledInEnv(), false)
  assert.equal(emailProvider(), null)
  const before = { flag: process.env.FOLLOWUP_SENDING, key: process.env.RESEND_API_KEY }
  try {
    // A key alone is not permission to send; nor is anything but the exact word.
    process.env.RESEND_API_KEY = 're_test_not_a_real_key'
    for (const value of ['1', 'yes', 'TRUE', 'on', '']) {
      process.env.FOLLOWUP_SENDING = value
      assert.equal(emailProvider(), null, JSON.stringify(value))
    }
    process.env.FOLLOWUP_SENDING = 'true'
    assert.equal(emailProvider()?.id, 'resend')
    delete process.env.RESEND_API_KEY
    assert.equal(emailProvider(), null, 'and the flag alone, without a key, sends nothing either')
  } finally {
    if (before.flag === undefined) delete process.env.FOLLOWUP_SENDING
    else process.env.FOLLOWUP_SENDING = before.flag
    if (before.key === undefined) delete process.env.RESEND_API_KEY
    else process.env.RESEND_API_KEY = before.key
  }
})

test('default sequences reference real templates; steps are validated as data', () => {
  const keys = new Set(MASTER_TEMPLATES.map((m) => m.key))
  assert.equal(MASTER_SEQUENCES.length, 8)
  for (const s of MASTER_SEQUENCES) {
    assert.ok(Array.isArray(cleanSteps(s.steps, keys)), s.key)
    for (const exit of s.exits) assert.ok(FU_STAGES.some((x) => x.key === exit), `${s.key} exits on a real stage`)
  }
  // The enquiry is already confirmed by lib/patient-email.ts: this one must not send a second copy.
  assert.ok(MASTER_SEQUENCES.find((s) => s.key === 'inquiry_unbooked')!.steps.every((s) => s.kind === 'task'))
  assert.ok(!Array.isArray(cleanSteps([], keys)))
  assert.ok(!Array.isArray(cleanSteps([{ kind: 'run_code', delay_days: 0 }], keys)))
  assert.ok(!Array.isArray(cleanSteps([{ kind: 'send', delay_days: 0, template_key: 'not_a_template' }], keys)))
  assert.ok(!Array.isArray(cleanSteps([{ kind: 'send', delay_days: 400, template_key: 'final_checkin' }], keys)))
  assert.ok(!Array.isArray(cleanSteps([{ kind: 'task', delay_days: 1, title: '' }], keys)))
  assert.deepEqual(cleanSteps([{ kind: 'send', delay_days: 2, template_key: 'final_checkin', reasons: ['finance', 'made_up'], evil: 'x' }], keys), [
    { kind: 'send', delay_days: 2, template_key: 'final_checkin', reasons: ['finance'] },
  ])
})

test('quiet hours follow the clinic’s clock, across the change to winter time', () => {
  const tz = 'Europe/Sofia'
  // 20:00 to 09:00 local. In summer Sofia is UTC+3, in winter UTC+2.
  assert.equal(inQuietHours('2026-10-24T17:30:00Z', tz, 1200, 540), true, '20:30 summer time')
  assert.equal(inQuietHours('2026-10-26T17:30:00Z', tz, 1200, 540), false, '19:30 winter time, same UTC hour')
  assert.equal(inQuietHours('2026-11-23T10:00:00Z', tz, 1200, 540), false)
  assert.equal(nextAllowed('2026-11-23T10:00:00Z', tz, 1200, 540), '2026-11-23T10:00:00Z', 'allowed now: unchanged')
  assert.equal(nextAllowed('2026-11-23T20:00:00.000Z', tz, 1200, 540), '2026-11-24T07:00:00.000Z', '22:00 waits for 09:00')
  assert.equal(nextAllowed('2026-11-24T05:15:00.000Z', tz, 1200, 540), '2026-11-24T07:00:00.000Z', '07:15 waits for 09:00')
  assert.equal(inQuietHours('2026-11-23T23:00:00Z', tz, 600, 600), false, 'equal bounds mean no quiet hours')
})

// ---------------------------------------------------------------- the scenarios
type Database = Awaited<ReturnType<typeof database>>
const staff = (c: Clinic, who: 'owner' | 'reception' = 'reception'): Actor => ({ userId: c[who], source: 'staff' })

/** A database with sending allowed platform-wide, which each test then narrows. */
async function ready(): Promise<{ db: Database; service: ReturnType<typeof followupClient>; provider: FakeProvider; run: (now?: string) => ReturnType<typeof runDue> }> {
  const db = await database()
  await setGlobalPause(db, false)
  const service = followupClient(db)
  const provider = new FakeProvider()
  return { db, service, provider, run: (now = NOW) => runDue(service, { now, provider, envOn: true }) }
}
const consent = (db: Database, c: Clinic, leadId: string, purpose = 'follow_up') =>
  recordConsent(followupClient(db, c.reception), c.id, leadId, { purpose, granted: true, basis: 'Съгласи се на консултацията' }, staff(c), NOW)
const actions = (db: Database, leadId: string) =>
  rows<{ status: string; kind: string; skip_reason: string | null; step_index: number; due_at: Date }>(db, `select status, kind, skip_reason, step_index, due_at from followup_actions where lead_id = $1 order by created_at, step_index`, [leadId])
const enrolments = (db: Database, leadId: string) =>
  rows<{ status: string; stop_reason: string | null; key: string }>(db, `select e.status, e.stop_reason, s.key from followup_enrolments e join followup_sequences s on s.id = e.sequence_id where e.lead_id = $1 order by e.created_at`, [leadId])
const tasks = (db: Database, leadId: string) =>
  rows<{ kind: string; status: string; detail: string | null }>(db, `select kind, status, detail from followup_tasks where lead_id = $1 order by created_at`, [leadId])
const messages = (db: Database, leadId: string) =>
  rows<{ subject: string; state: string; body_text: string; to_address: string; template_version_id: string }>(db, `select subject, state, body_text, to_address, template_version_id from followup_messages where lead_id = $1 order by created_at`, [leadId])
const versionOf = async (db: Database, leadId: string) => (await rows<{ version: number }>(db, `select version from lead_followups where lead_id = $1`, [leadId]))[0].version

test('a new clinic gets the library as drafts: nothing is live and nothing can be sent', async () => {
  const { db, provider, run } = await ready()
  const c = await clinic(db)
  const owner = followupClient(db, c.owner)
  await provisionClinic(owner, c.id)
  await provisionClinic(owner, c.id) // again: adds nothing

  const templates = await listTemplates(owner, c.id)
  assert.equal(templates.length, 13)
  assert.ok(templates.every((t) => t.published === null && t.draft === 1 && !t.modified))
  const sequences = await listSequences(owner, c.id)
  assert.equal(sequences.length, 8)
  assert.ok(sequences.every((s) => s.status === 'draft'))
  // A sequence that sends cannot be switched on while its wording is unpublished.
  const reminders = sequences.find((s) => s.key === 'consultation_reminders')!
  assert.ok(reminders.blockers.length > 0)
  await assert.rejects(setSequenceStatus(owner, c.id, reminders.id, 'live', staff(c, 'owner'), NOW), FollowupError)

  const l = await lead(db, c.id)
  await book(db, c.id, l, at(3))
  await run()
  await run(at(3))
  assert.equal(provider.calls, 0)
  assert.deepEqual(await enrolments(db, l), [])
})

test('with the module off for a clinic nothing is tracked, enrolled or recorded', async () => {
  const { db, service, provider, run } = await ready()
  const c = await clinic(db, { module: false })
  const l = await lead(db, c.id)
  await attended(db, c.id, l)
  assert.equal(await reconcile(service, c.id, { userId: null, source: 'system' }, NOW), 0)
  await run()
  await assert.rejects(recordOutcome(followupClient(db, c.reception), c.id, l, { to: 'treatment_proposed' }, 0, staff(c), NOW), FollowupError)
  assert.deepEqual(await rows(db, `select 1 from lead_followups where organization_id = $1`, [c.id]), [])
  assert.equal(provider.calls, 0)
})

test('switching the module on does not enrol a clinic’s history; a lead that arrives afterwards is acted on once', async () => {
  const { db, service, run } = await ready()
  const c = await clinic(db)
  await goLive(db, c, ['inquiry_unbooked'])
  const old = await lead(db, c.id, { created_at: '2025-06-01T09:00:00Z' })
  const older = [await lead(db, c.id, { created_at: '2025-03-01T09:00:00Z' }), await lead(db, c.id, { created_at: '2025-04-01T09:00:00Z' })]
  await attended(db, c.id, older[0], '2025-03-10T09:00:00Z')
  const fresh = await lead(db, c.id)

  // The same thing noticed twice, and by two workers at once.
  await run()
  await Promise.all([run(), run(), reconcile(service, c.id, { userId: null, source: 'system' }, NOW)])

  assert.deepEqual(await enrolments(db, old), [], 'a lead from before the module was switched on is only recorded')
  for (const l of [old, ...older]) {
    assert.deepEqual(await enrolments(db, l), [])
    assert.deepEqual(await tasks(db, l), [])
    assert.equal((await rows(db, `select 1 from followup_events where lead_id = $1 and kind = 'tracked'`, [l])).length, 1, 'recorded once')
  }
  assert.equal((await rows<{ last_stage: string }>(db, `select last_stage from lead_followups where lead_id = $1`, [older[0]]))[0].last_stage, 'consultation_attended')
  assert.deepEqual((await enrolments(db, fresh)).map((e) => e.key), ['inquiry_unbooked'], 'one enrolment')
  assert.equal((await actions(db, fresh)).length, 1, 'one step scheduled')
  assert.equal((await rows(db, `select 1 from followup_events where lead_id = $1 and kind = 'tracked'`, [fresh])).length, 1)

  await run(at(1))
  await run(at(1))
  await run(at(3))
  assert.deepEqual((await tasks(db, fresh)).map((t) => t.kind), ['callback', 'callback'], 'each reminder to the team once')
  assert.deepEqual((await enrolments(db, fresh)).map((e) => e.status), ['completed'])
})

test('reception records outcomes in single steps; two people cannot overwrite each other; another clinic can do nothing', async () => {
  const { db } = await ready()
  const a = await clinic(db)
  const b = await clinic(db)
  const l = await lead(db, a.id)
  await attended(db, a.id, l)
  const reception = followupClient(db, a.reception)
  const before = (await rows<{ n: number }>(db, `select count(*)::int as n from tracking_events where lead_id = $1`, [l]))[0].n
  const historyBefore = (await rows<{ n: number }>(db, `select count(*)::int as n from lead_status_history where lead_id = $1`, [l]))[0].n

  await reconcile(reception, a.id, staff(a), NOW)
  let v = await versionOf(db, l)
  v = await recordOutcome(reception, a.id, l, { to: 'treatment_proposed' }, v, staff(a), NOW)
  // A second person, working from the screen as it was before that save.
  await assert.rejects(recordOutcome(followupClient(db, a.owner), a.id, l, { to: 'treatment_accepted' }, v - 1, staff(a, 'owner'), NOW), /changed by someone else/)
  v = await recordOutcome(reception, a.id, l, { to: 'decision_pending', reason: 'timing', callback_on: '2026-12-05' }, v, staff(a), NOW)
  v = await recordOutcome(reception, a.id, l, { to: 'treatment_accepted' }, v, staff(a), NOW)
  await recordOutcome(reception, a.id, l, { to: 'treatment_started', on: '2026-11-23' }, v, staff(a), NOW)

  const view = (await rows<{ stage: string; started_on: string; lead_status: string }>(db, `select stage, started_on::text, lead_status from followup_lead_state where lead_id = $1`, [l]))[0]
  assert.deepEqual(view, { stage: 'treatment_started', started_on: '2026-11-23', lead_status: 'attended' })
  const history = await rows<{ kind: string; to_stage: string; actor_user_id: string }>(db, `select kind, to_stage, actor_user_id from followup_events where lead_id = $1 and kind = 'outcome' order by created_at`, [l])
  assert.deepEqual(history.map((h) => h.to_stage), ['treatment_proposed', 'decision_pending', 'treatment_accepted', 'treatment_started'])
  assert.ok(history.every((h) => h.actor_user_id === a.reception), 'each entry is signed by the person who made it')

  // None of that touched the pipeline or the conversion stream.
  assert.equal((await rows<{ n: number }>(db, `select count(*)::int as n from tracking_events where lead_id = $1`, [l]))[0].n, before)
  assert.equal((await rows<{ n: number }>(db, `select count(*)::int as n from lead_status_history where lead_id = $1`, [l]))[0].n, historyBefore)

  // Staff of another clinic, pointing the same code at this clinic's lead.
  const stranger = followupClient(db, b.owner)
  const untouched = await versionOf(db, l)
  await assert.rejects(recordOutcome(stranger, a.id, l, { to: 'treatment_accepted', correction: true, note: 'not mine' }, untouched, staff(b, 'owner'), NOW))
  await assert.rejects(setLeadFlag(stranger, a.id, l, 'do_not_contact', true, staff(b, 'owner'), NOW))
  await assert.rejects(recordConsent(stranger, a.id, l, { purpose: 'marketing', granted: true, basis: 'made up' }, staff(b, 'owner'), NOW))
  await assert.rejects(recordOutcome(stranger, b.id, l, { to: 'treatment_accepted' }, untouched, staff(b, 'owner'), NOW), FollowupError)
  assert.equal(await versionOf(db, l), untouched)
  assert.deepEqual(await rows(db, `select 1 from followup_consents where lead_id = $1`, [l]), [])
  // A viewer of the right clinic can look but not record.
  await assert.rejects(setLeadFlag(followupClient(db, a.viewer), a.id, l, 'paused', true, { userId: a.viewer, source: 'staff' }, NOW))
  assert.equal(await versionOf(db, l), untouched)
})

test('an unknown outcome becomes a question for the clinic, not a follow-up', async () => {
  const { db, provider, run } = await ready()
  const c = await clinic(db)
  await goLive(db, c, ['consultation_reminders', 'consultation_pending', 'no_show'])
  const l = await lead(db, c.id)
  const appointment = await book(db, c.id, l, at(2))
  await run()
  assert.equal(provider.sent.size, 1, 'the confirmation')

  await run(at(1))
  assert.equal(provider.sent.size, 2, 'the reminder, the day before')

  // Two days and an hour later the consultation time has passed and nobody said what happened.
  await run(at(2.05))
  const flagged = (await rows<{ outcome_unconfirmed: boolean; stage: string }>(db, `select outcome_unconfirmed, stage from followup_lead_state where lead_id = $1`, [l]))[0]
  assert.deepEqual(flagged, { outcome_unconfirmed: true, stage: 'consultation_booked' }, 'stored as unknown; the stage is not guessed')
  assert.deepEqual((await tasks(db, l)).map((t) => [t.kind, t.status]), [['record_outcome', 'open']])
  await run(at(3))
  await run(at(9))
  assert.deepEqual((await tasks(db, l)).length, 1, 'asked once, not every time the worker runs')
  assert.deepEqual((await enrolments(db, l)).map((e) => e.key), ['consultation_reminders'], 'not enrolled in anything after the consultation')
  assert.equal((await messages(db, l)).length, 2, 'the confirmation and the reminder, sent before the consultation, and nothing since')

  // The clinic answers. The question closes and the right journey starts.
  await appointmentStatus(db, appointment, 'no_show')
  await run(at(9))
  assert.deepEqual((await tasks(db, l)).map((t) => [t.kind, t.status]), [['record_outcome', 'done'], ['callback', 'open']])
  assert.equal((await rows<{ outcome_unconfirmed: boolean }>(db, `select outcome_unconfirmed from lead_followups where lead_id = $1`, [l]))[0].outcome_unconfirmed, false)
  assert.deepEqual((await enrolments(db, l)).map((e) => [e.key, e.status]), [['consultation_reminders', 'completed'], ['no_show', 'active']])
})

test('decision pending: the journey follows the recorded reason, each step once, and only with a recorded permission', async () => {
  const { db, provider, run } = await ready()
  const c = await clinic(db)
  await goLive(db, c, ['consultation_pending', 'pending_finance'])
  const reception = followupClient(db, c.reception)

  // No permission to follow up was recorded: the step is not sent and a person is asked.
  const silent = await lead(db, c.id)
  await attended(db, c.id, silent)
  await reconcile(reception, c.id, staff(c), NOW)
  await recordOutcome(reception, c.id, silent, { to: 'decision_pending', reason: 'questions' }, await versionOf(db, silent), staff(c), NOW)
  await run(at(1))
  assert.equal(provider.calls, 0, 'an enquiry is not permission to follow up a consultation')
  assert.deepEqual((await actions(db, silent))[0].skip_reason, 'no_permission')
  assert.deepEqual((await tasks(db, silent)).map((t) => t.kind), ['review'])

  // With it: day 1, day 4 by reason, day 10 a person, day 21 the last note.
  const l = await lead(db, c.id, { name: 'Елена Примерова' })
  await attended(db, c.id, l)
  await consent(db, c, l)
  await recordOutcome(reception, c.id, l, { to: 'decision_pending', reason: 'questions' }, await versionOf(db, l), staff(c), NOW)
  assert.deepEqual((await enrolments(db, l)).map((e) => e.key), ['consultation_pending'])
  await run() // nothing is due on the day itself
  assert.equal((await messages(db, l)).length, 0)
  for (const day of [1, 1, 4, 4, 10, 10, 21, 21, 30]) await run(at(day))

  const sent = await messages(db, l)
  assert.deepEqual(sent.map((m) => m.subject), [`Благодарим Ви, че посетихте ${sent[0].subject.split('посетихте ')[1]}`, sent[1].subject, sent[2].subject])
  assert.match(sent[1].subject, /^Имате ли въпроси\?/, 'day 4 is the template for “unanswered questions”')
  assert.match(sent[2].subject, /^Последно съобщение/)
  assert.match(sent[0].body_text, /^Здравейте, Елена,/)
  assert.deepEqual((await tasks(db, l)).filter((t) => t.kind === 'human_follow_up').length, 1, 'day 10 is a person, not a message')
  assert.deepEqual((await actions(db, l)).map((a) => [a.step_index, a.status]), [[0, 'sent'], [1, 'sent'], [4, 'done'], [5, 'sent']])
  assert.deepEqual((await enrolments(db, l)).map((e) => e.status), ['completed'])

  // A financial reason takes the financial journey instead of the general one, never both.
  const f = await lead(db, c.id)
  await attended(db, c.id, f)
  await consent(db, c, f)
  let v = await recordOutcome(reception, c.id, f, { to: 'decision_pending', reason: 'unknown' }, await versionOf(db, f), staff(c), NOW)
  assert.deepEqual((await enrolments(db, f)).map((e) => [e.key, e.status]), [['consultation_pending', 'active']])
  v = await recordOutcome(reception, c.id, f, { to: 'decision_pending', reason: 'finance' }, v, staff(c), NOW)
  assert.deepEqual((await enrolments(db, f)).map((e) => [e.key, e.status]), [['consultation_pending', 'stopped'], ['pending_finance', 'active']])
  for (const day of [1, 4]) await run(at(day))
  const finance = await messages(db, f)
  assert.equal(finance.length, 2)
  assert.match(finance[1].body_text, /https:\/\/clinic\.example\.test\/payment/, 'the clinic’s own approved link, nothing invented')
  void v
})

test('a template changed while someone is enrolled: a scheduled step keeps its pinned wording, later steps use what is published then', async () => {
  const { db, run } = await ready()
  const c = await clinic(db)
  await goLive(db, c, ['consultation_pending'])
  const reception = followupClient(db, c.reception)
  const owner = followupClient(db, c.owner)
  const l = await lead(db, c.id)
  await attended(db, c.id, l)
  await consent(db, c, l)
  await recordOutcome(reception, c.id, l, { to: 'decision_pending', reason: 'questions' }, await versionOf(db, l), staff(c), NOW)

  const template = async (key: string) => (await rows<{ id: string }>(db, `select id from followup_templates where organization_id = $1 and key = $2`, [c.id, key]))[0].id
  const edit = async (key: string, subject: string, publish: boolean) => {
    const id = await template(key)
    const current = (await rows<{ preview: string; body: string }>(db, `select preview, body from followup_template_versions where template_id = $1 order by number desc limit 1`, [id]))[0]
    await saveTemplateDraft(reception, c.id, id, { subject, preview: current.preview, body: current.body }, NOW)
    if (publish) await publishTemplate(owner, c.id, id, staff(c, 'owner'), NOW)
  }
  // The day-1 step is already scheduled. Its template gets a new published version, and a draft on top.
  await edit('post_consultation_checkin', 'Нова тема — {{clinic.name}}', true)
  await edit('post_consultation_checkin', 'Чернова, която никой не е одобрил', false)
  // The day-4 template is changed before day 4 is scheduled.
  await edit('pending_questions', 'Останаха ли въпроси? — {{clinic.name}}', true)

  await run(at(1))
  await run(at(4))
  const sent = await messages(db, l)
  assert.match(sent[0].subject, /^Благодарим Ви, че посетихте/, 'the step scheduled before the change went out as approved at the time')
  assert.match(sent[1].subject, /^Останаха ли въпроси\?/, 'the step scheduled afterwards uses the newer approved wording')
  const versions = await rows<{ number: number; status: string }>(db, `select number, status from followup_template_versions where template_id = $1 order by number`, [await template('post_consultation_checkin')])
  assert.deepEqual(versions, [{ number: 1, status: 'retired' }, { number: 2, status: 'published' }, { number: 3, status: 'draft' }], 'history is kept; a draft changes nothing that is live')
})

test('a treatment start just before a send: nothing goes out and the rest is cancelled', async () => {
  const { db, provider, run } = await ready()
  const c = await clinic(db)
  await goLive(db, c, ['consultation_pending'])
  const reception = followupClient(db, c.reception)
  const l = await lead(db, c.id)
  await attended(db, c.id, l)
  await consent(db, c, l)
  let v = await recordOutcome(reception, c.id, l, { to: 'decision_pending', reason: 'time_to_decide' }, await versionOf(db, l), staff(c), NOW)
  await run(at(1))
  assert.equal(provider.sent.size, 1)

  v = await recordOutcome(reception, c.id, l, { to: 'treatment_accepted' }, v, staff(c), at(3.9))
  await recordOutcome(reception, c.id, l, { to: 'treatment_started' }, v, staff(c), at(3.95))
  await run(at(4))
  await run(at(21))
  assert.equal(provider.sent.size, 1, 'no further message')
  assert.deepEqual((await enrolments(db, l)).map((e) => [e.status, e.stop_reason]), [['stopped', 'moved:treatment_accepted']])
  assert.deepEqual((await actions(db, l)).map((a) => a.status), ['sent', 'cancelled'])

  // The same, when the reaction never ran: the pipeline moved (a sale recorded on
  // the lead page) between two worker runs, and the step was claimed regardless.
  const racing = await lead(db, c.id)
  await attended(db, c.id, racing)
  await consent(db, c, racing)
  await recordOutcome(reception, c.id, racing, { to: 'decision_pending', reason: 'time_to_decide' }, await versionOf(db, racing), staff(c), NOW)
  await db.query(`insert into sales (organization_id, lead_id, amount_minor, currency) values ($1, $2, 400000, 'EUR')`, [c.id, racing])
  await db.query(`update lead_followups set last_stage = 'treatment_accepted', last_appointment_id = (select id from appointments where lead_id = $1) where lead_id = $1`, [racing])
  await run(at(1))
  assert.equal((await messages(db, racing)).length, 0)
  assert.deepEqual((await actions(db, racing)).map((a) => [a.status, a.skip_reason]), [['skipped', 'moved_on']], 'the check at the moment of sending is what stops it')
  assert.deepEqual((await enrolments(db, racing)).map((e) => [e.status, e.stop_reason]), [['stopped', 'guard:moved_on']], 'and it closes the journey the reaction should have closed')
  assert.equal((await rows(db, `select 1 from followup_events where lead_id = $1 and kind = 'not_sent'`, [racing])).length, 1, 'with the reason on file')
})

test('a reply pauses the sequence and waits for a person; staff decide when automation resumes', async () => {
  const { db, provider, run } = await ready()
  const c = await clinic(db)
  await goLive(db, c, ['consultation_pending'])
  const reception = followupClient(db, c.reception)
  const l = await lead(db, c.id)
  await attended(db, c.id, l)
  await consent(db, c, l)
  await recordOutcome(reception, c.id, l, { to: 'decision_pending', reason: 'questions' }, await versionOf(db, l), staff(c), NOW)
  await run(at(1))
  assert.equal(provider.sent.size, 1)

  assert.equal(await recordReply(reception, c.id, l, staff(c), at(2)), true)
  assert.deepEqual((await enrolments(db, l)).map((e) => [e.status, e.stop_reason]), [['paused', 'reply']])
  assert.deepEqual((await tasks(db, l)).map((t) => [t.kind, t.status]), [['reply', 'open']])
  assert.equal((await rows<{ awaiting_staff: boolean }>(db, `select awaiting_staff from lead_followups where lead_id = $1`, [l]))[0].awaiting_staff, true)
  await run(at(4))
  await run(at(5))
  assert.equal(provider.sent.size, 1, 'nothing is sent while the patient waits for a person')
  assert.deepEqual((await actions(db, l)).map((a) => a.status), ['sent', 'scheduled'], 'the step waits; it is not dropped')

  await assert.rejects(resumeLead(reception, c.id, l, staff(c), at(5)), /Answer or close/)
  await resolveReplies(reception, c.id, l, staff(c), at(5))
  await run(at(5))
  assert.equal(provider.sent.size, 1, 'answering does not restart automation by itself')
  await resumeLead(reception, c.id, l, staff(c), at(5))
  await run(at(5))
  assert.equal(provider.sent.size, 2)
  assert.deepEqual((await tasks(db, l)).map((t) => [t.kind, t.status]), [['reply', 'done']])

  // A reply reported twice by a provider (same id) is one reply.
  const hook: Actor = { userId: null, source: 'webhook' }
  const service = followupClient(db)
  assert.equal(await recordReply(service, c.id, l, hook, at(6), 'inbound_1'), true)
  assert.equal(await recordReply(service, c.id, l, hook, at(6), 'inbound_1'), false)
  assert.equal((await rows(db, `select 1 from followup_inbound where lead_id = $1 and status = 'open'`, [l])).length, 1)
})

test('opt-out, bounce, complaint and “do not contact” stop every sequence of the clinic for that address', async () => {
  const { db, service, provider, run } = await ready()
  const c = await clinic(db)
  const other = await clinic(db)
  await goLive(db, c, ['consultation_reminders', 'consultation_pending'])
  await goLive(db, other, ['consultation_reminders'])
  const reception = followupClient(db, c.reception)
  const hook: Actor = { userId: null, source: 'webhook' }
  const pending = async (email: string) => {
    const l = await lead(db, c.id, { email })
    await attended(db, c.id, l)
    await consent(db, c, l)
    await recordOutcome(reception, c.id, l, { to: 'decision_pending', reason: 'questions' }, await versionOf(db, l), staff(c), NOW)
    return l
  }

  // Opt-out through the link.
  const out = await pending('optout@example.test')
  await run(at(1))
  await optOut(service, c.id, out, hook, at(2), 'unsubscribe_link')
  assert.deepEqual((await enrolments(db, out)).map((e) => [e.status, e.stop_reason]), [['stopped', 'opt_out']])
  const suppressed = await rows<{ address_hash: string; reason: string }>(db, `select address_hash, reason from followup_suppressions where organization_id = $1`, [c.id])
  assert.deepEqual(suppressed, [{ address_hash: addressHash('OptOut@Example.test '), reason: 'opt_out' }], 'stored as a hash of the normalised address')

  // The same person enquires again with the same address, and books: still nothing is sent.
  const again = await lead(db, c.id, { email: 'optout@example.test' })
  await book(db, c.id, again, at(6))
  await run(at(2))
  assert.deepEqual((await actions(db, again)).map((a) => [a.status, a.skip_reason]), [['skipped', 'suppressed'], ['scheduled', null]])
  // Another clinic is not affected by this clinic's list.
  const elsewhere = await lead(db, other.id, { email: 'optout@example.test' })
  await book(db, other.id, elsewhere, at(6))
  await run(at(2))
  assert.equal((await messages(db, elsewhere)).length, 1)

  // A permanent bounce, delivered twice and followed by a late "delivered".
  const bounced = await pending('bounce@example.test')
  await run(at(1))
  const providerId = (await rows<{ provider_id: string }>(db, `select provider_id from followup_messages where lead_id = $1`, [bounced]))[0].provider_id
  assert.equal(await providerEvent(service, { provider_id: providerId, kind: 'bounced', event_id: 'evt_bounce_1' }, at(1.1)), true)
  assert.equal(await providerEvent(service, { provider_id: providerId, kind: 'bounced', event_id: 'evt_bounce_1' }, at(1.1)), false, 'the duplicate changes nothing')
  assert.equal(await providerEvent(service, { provider_id: providerId, kind: 'delivered', event_id: 'evt_late' }, at(1.2)), true)
  assert.equal(await providerEvent(service, { provider_id: 'not_ours', kind: 'bounced', event_id: 'evt_x' }, at(1.2)), false)
  assert.equal((await messages(db, bounced))[0].state, 'bounced', 'a late “delivered” does not hide the bounce')
  assert.deepEqual((await enrolments(db, bounced)).map((e) => [e.status, e.stop_reason]), [['stopped', 'bounce']])

  const complained = await pending('complaint@example.test')
  await run(at(1))
  const complaintId = (await rows<{ provider_id: string }>(db, `select provider_id from followup_messages where lead_id = $1`, [complained]))[0].provider_id
  await providerEvent(service, { provider_id: complaintId, kind: 'complained', event_id: 'evt_complaint' }, at(1.1))
  assert.deepEqual((await enrolments(db, complained)).map((e) => e.status), ['stopped'])

  // "Do not contact", set by reception.
  const dnc = await pending('dnc@example.test')
  await setLeadFlag(reception, c.id, dnc, 'do_not_contact', true, staff(c), at(0.5))
  assert.deepEqual((await enrolments(db, dnc)).map((e) => [e.status, e.stop_reason]), [['stopped', 'do_not_contact']])

  const before = provider.sent.size
  for (const day of [4, 10, 21]) await run(at(day))
  for (const l of [out, bounced, complained, dnc]) assert.ok((await messages(db, l)).length <= 1)
  assert.equal(provider.sent.size - before, 1, 'only the other clinic’s reminder went out in all that time')
  assert.deepEqual((await rows<{ reason: string }>(db, `select reason from followup_suppressions where organization_id = $1 order by reason`, [c.id])).map((r) => r.reason), ['complaint', 'hard_bounce', 'manual', 'opt_out'])
})

test('a provider time-out is retried with the same key: one message, however many attempts; three failures go to a person', async () => {
  const { db, provider, run } = await ready()
  const c = await clinic(db)
  await goLive(db, c, ['consultation_reminders'])
  const logged: string[] = []
  const original = console.error
  console.error = (...args: unknown[]) => { logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')) }
  try {
    const l = await lead(db, c.id, { email: 'retry.patient@example.test', name: 'Стефан Повторов' })
    await book(db, c.id, l, at(5))
    provider.failNext = 1
    assert.deepEqual([(await run()).retried, (await run()).sent], [1, 0], 'not retried at once: it waits its turn')
    assert.equal((await messages(db, l))[0].state, 'queued', 'the words are stored before the provider is asked')
    const retry = await run(at(0.01))
    assert.equal(retry.sent, 1)
    const keys = [...provider.sent.keys()]
    assert.equal(keys.length, 1, 'one message at the provider')
    assert.equal((await messages(db, l)).length, 1, 'and one on file')
    assert.equal(provider.calls, 2, 'two attempts, the same idempotency key')

    const doomed = await lead(db, c.id, { email: 'doomed.patient@example.test', name: 'Надежда Неуспешна' })
    await book(db, c.id, doomed, at(5))
    provider.failNext = 3
    const totals = { retried: 0, failed: 0 }
    for (const minutes of [0, 15, 60]) {
      const r = await run(new Date(Date.parse(NOW) + minutes * 60_000).toISOString())
      totals.retried += r.retried
      totals.failed += r.failed
    }
    assert.deepEqual(totals, { retried: 2, failed: 1 })
    assert.equal((await messages(db, doomed))[0].state, 'failed')
    assert.deepEqual((await actions(db, doomed)).map((a) => [a.status, a.skip_reason]), [['failed', 'provider_failed']])
    assert.deepEqual((await tasks(db, doomed)).map((t) => t.kind), ['review'])
    await run(at(1))
    assert.equal((await messages(db, doomed)).length, 1, 'a failed step is not picked up again')

    // What reached the log while all that went wrong: ids and counts, never the person.
    assert.ok(logged.length >= 4)
    const all = logged.join('\n')
    for (const secret of ['retry.patient', 'doomed.patient', 'Стефан', 'Надежда', 'Потвърждение', '@example.test']) {
      assert.ok(!all.includes(secret), `the log does not contain ${secret}`)
    }
  } finally {
    console.error = original
  }
})

test('a moved appointment gets a new confirmation and reminder; the old reminder is cancelled; missing details block the send', async () => {
  const { db, run } = await ready()
  const c = await clinic(db)
  await goLive(db, c, ['consultation_reminders'])
  const l = await lead(db, c.id)
  const first = await book(db, c.id, l, at(5))
  await run()
  assert.equal((await messages(db, l)).length, 1)
  assert.deepEqual((await actions(db, l)).map((a) => a.status), ['sent', 'scheduled'])

  // Moved by cancelling and booking again, as the lead page does it.
  await appointmentStatus(db, first, 'cancelled')
  await run(at(0.01))
  await book(db, c.id, l, at(8.1))
  await run(at(0.02))
  let sent = await messages(db, l)
  assert.equal(sent.length, 2, 'a confirmation of the new time')
  assert.notEqual(sent[0].body_text, sent[1].body_text)
  assert.deepEqual((await actions(db, l)).map((a) => a.status), ['sent', 'cancelled', 'sent', 'scheduled'])
  await run(at(4))
  assert.equal((await messages(db, l)).length, 2, 'the reminder for the old time never goes out')
  await run(at(7.1))
  sent = await messages(db, l)
  assert.equal(sent.length, 3)
  assert.match(sent[2].subject, /^Напомняне/)

  // A second appointment added without cancelling the first is noticed too.
  const added = await lead(db, c.id)
  await book(db, c.id, added, at(5))
  await run()
  await book(db, c.id, added, at(9))
  await run(at(0.02))
  assert.deepEqual((await enrolments(db, added)).map((e) => [e.status, e.stop_reason]), [['stopped', 'replaced'], ['active', null]])

  // A clinic that never filled in its address: the confirmation needs it, so it is not sent.
  const bare = await clinic(db)
  await goLive(db, bare, ['consultation_reminders'])
  await db.query(`update followup_settings set brand = '{}' where organization_id = $1`, [bare.id])
  const m = await lead(db, bare.id)
  await book(db, bare.id, m, at(5))
  await run()
  assert.equal((await messages(db, m)).length, 0)
  assert.deepEqual((await actions(db, m)).map((a) => [a.status, a.skip_reason]), [['skipped', 'missing_tags'], ['scheduled', null]])
  const task = (await tasks(db, m))[0]
  assert.equal(task.kind, 'missing_data')
  assert.equal(task.detail, 'clinic.address, clinic.phone', 'the task names the fields, not the patient')
})

test('a wrong outcome that is corrected takes its automation with it', async () => {
  const { db, provider, run } = await ready()
  const c = await clinic(db)
  await goLive(db, c, ['consultation_pending'])
  const reception = followupClient(db, c.reception)
  const l = await lead(db, c.id)
  await attended(db, c.id, l)
  await consent(db, c, l)
  const v = await recordOutcome(reception, c.id, l, { to: 'decision_pending', reason: 'comparing' }, await versionOf(db, l), staff(c), NOW)
  assert.deepEqual((await enrolments(db, l)).map((e) => e.status), ['active'])

  await recordOutcome(reception, c.id, l, { to: 'consultation_attended', correction: true, note: 'Отбелязано на грешен пациент' }, v, staff(c), at(0.2))
  assert.deepEqual((await enrolments(db, l)).map((e) => [e.status, e.stop_reason]), [['stopped', 'corrected']])
  assert.deepEqual((await actions(db, l)).map((a) => a.status), ['cancelled'])
  for (const day of [1, 4, 10, 21]) await run(at(day))
  assert.equal(provider.calls, 0)
  assert.deepEqual(await tasks(db, l), [])
  const correction = (await rows<{ kind: string; detail: { note: string } }>(db, `select kind, detail from followup_events where lead_id = $1 and kind = 'correction'`, [l]))[0]
  assert.equal(correction.detail.note, 'Отбелязано на грешен пациент', 'the correction and its reason are on file')
})

test('marketing never starts from an enquiry, needs the clinic’s approval of that purpose, and always carries a way out', async () => {
  const { db, provider, run } = await ready()
  const before = process.env.APP_BASE_URL
  try {
    // A clinic that approved service messages only cannot switch a marketing sequence on.
    const cautious = await clinic(db)
    await db.query(`update followup_settings set purposes_approved = '{"service": true}' where organization_id = $1`, [cautious.id])
    await goLive(db, cautious, [])
    const nurture = (await listSequences(followupClient(db, cautious.owner), cautious.id)).find((s) => s.key === 'education_nurture')!
    await assert.rejects(setSequenceStatus(followupClient(db, cautious.owner), cautious.id, nurture.id, 'live', staff(cautious, 'owner'), NOW), /not approved this kind of message/)

    const c = await clinic(db)
    await goLive(db, c, ['education_nurture'])
    const reception = followupClient(db, c.reception)
    // An enquiry with the landing page's marketing checkbox ticked is still not an opt-in here.
    const l = await lead(db, c.id)
    await db.query(`update leads set consent_marketing = true where id = $1`, [l])
    await run()
    assert.deepEqual(await enrolments(db, l), [])

    // An explicit, recorded opt-in is the only way in.
    await consent(db, c, l, 'marketing')
    assert.deepEqual((await enrolments(db, l)).map((e) => e.key), ['education_nurture'])
    // No public address for the unsubscribe link: the message must carry one, so it is not sent.
    process.env.APP_BASE_URL = 'http://localhost:3100'
    await run(at(14))
    assert.equal(provider.calls, 0)
    assert.deepEqual((await actions(db, l)).map((a) => [a.step_index, a.status, a.skip_reason]), [[0, 'skipped', 'missing_tags'], [1, 'scheduled', null]])

    process.env.APP_BASE_URL = 'https://app.example.test'
    await run(at(60))
    const sent = await messages(db, l)
    assert.equal(sent.length, 1)
    const token = (await rows<{ unsubscribe_token: string }>(db, `select unsubscribe_token from lead_followups where lead_id = $1`, [l]))[0].unsubscribe_token
    assert.ok(sent[0].body_text.includes(`https://app.example.test/u/${token}`))

    // Withdrawing marketing stops marketing, and only marketing.
    const both = await lead(db, c.id)
    await consent(db, c, both, 'marketing')
    await recordConsent(reception, c.id, both, { purpose: 'marketing', granted: false, basis: 'Помоли по телефона' }, staff(c), at(1))
    assert.deepEqual((await enrolments(db, both)).map((e) => [e.status, e.stop_reason]), [['stopped', 'consent_withdrawn']])
    await run(at(14))
    assert.equal((await messages(db, both)).length, 0)
  } finally {
    if (before === undefined) delete process.env.APP_BASE_URL
    else process.env.APP_BASE_URL = before
  }
})

test('each switch on its own stops sending at once; night-time sends wait for the morning', async () => {
  const { db, service, run } = await ready()
  const provider = new FakeProvider()
  const scenario = async (o: { sending?: boolean } = {}) => {
    const c = await clinic(db)
    await goLive(db, c, ['consultation_reminders'])
    if (o.sending === false) await db.query(`update followup_settings set sending_enabled = false where organization_id = $1`, [c.id])
    const l = await lead(db, c.id)
    await book(db, c.id, l, at(5))
    return { c, l }
  }
  const reason = async (l: string) => (await actions(db, l))[0]

  // The environment flag is off: what a deployment looks like until someone sets it.
  const env = await scenario()
  await runDue(service, { now: NOW, provider, envOn: false })
  assert.deepEqual([(await reason(env.l)).status, (await reason(env.l)).skip_reason], ['skipped', 'env_off'])
  // No provider at all (no key), flag on.
  const keyless = await scenario()
  await runDue(service, { now: NOW, provider: null, envOn: true })
  assert.equal((await reason(keyless.l)).skip_reason, 'no_provider')
  // With the real defaults and nothing injected, the answer is the same.
  const defaults = await scenario()
  await runDue(service, { now: NOW })
  assert.equal((await reason(defaults.l)).skip_reason, 'env_off')

  // The platform-wide pause in the database.
  await setGlobalPause(db, true)
  const global = await scenario()
  await run()
  assert.equal((await reason(global.l)).skip_reason, 'global_pause')
  await setGlobalPause(db, false)

  // The per-clinic switch, which is off until an operator turns it on.
  const off = await scenario({ sending: false })
  await runDue(service, { now: NOW, provider, envOn: true })
  assert.equal((await reason(off.l)).skip_reason, 'org_sending_off')

  // The clinic's own pause, set by its owner.
  const paused = await scenario()
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [paused.c.owner])
  await db.exec(`set role authenticated`)
  await db.query(`update followup_settings set paused = true where organization_id = $1`, [paused.c.id])
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`)
  await runDue(service, { now: NOW, provider, envOn: true })
  assert.equal((await reason(paused.l)).skip_reason, 'clinic_paused')

  // No sender address for the clinic.
  const anonymous = await scenario()
  await db.query(`update organizations set patient_email_from = null where id = $1`, [anonymous.c.id])
  await runDue(service, { now: NOW, provider, envOn: true })
  assert.equal((await reason(anonymous.l)).skip_reason, 'no_sender')

  assert.equal(provider.calls, 0, 'through all of that, the provider was never asked')
  for (const l of [env.l, keyless.l, defaults.l, global.l, off.l, paused.l, anonymous.l]) {
    assert.equal((await messages(db, l)).length, 0)
    assert.equal((await rows(db, `select 1 from followup_events where lead_id = $1 and kind = 'not_sent'`, [l])).length, 1, 'each with its reason on file')
  }

  // Night: 22:00 in Sofia. The step is held until 09:00, not dropped.
  const night = await scenario()
  const late = '2026-11-23T20:00:00.000Z'
  const held = await runDue(service, { now: late, provider, envOn: true })
  assert.equal(held.deferred, 1)
  assert.equal(provider.calls, 0)
  const waiting = (await actions(db, night.l))[0]
  assert.equal(waiting.status, 'scheduled')
  assert.equal(new Date(waiting.due_at).toISOString(), '2026-11-24T07:00:00.000Z')
  await runDue(service, { now: '2026-11-24T06:59:00.000Z', provider, envOn: true })
  assert.equal(provider.calls, 0)
  await runDue(service, { now: '2026-11-24T07:00:00.000Z', provider, envOn: true })
  assert.equal(provider.sent.size, 1)
})

test('one clinic’s wording changes neither the master nor another clinic; a draft does not touch what is live', async () => {
  const { db } = await ready()
  const a = await clinic(db)
  const b = await clinic(db)
  await goLive(db, a, [])
  await goLive(db, b, [])
  const ownerA = followupClient(db, a.owner)
  const idOf = async (c: Clinic) => (await rows<{ id: string }>(db, `select id from followup_templates where organization_id = $1 and key = 'final_checkin'`, [c.id]))[0].id
  const master = MASTER_TEMPLATES.find((m) => m.key === 'final_checkin')!
  const masterBody = master.body

  await saveTemplateDraft(followupClient(db, a.reception), a.id, await idOf(a), { subject: 'Сбогуване от {{clinic.name}}', preview: master.preview, body: master.body }, NOW)
  let listA = (await listTemplates(ownerA, a.id)).find((t) => t.key === 'final_checkin')!
  assert.deepEqual([listA.published, listA.draft, listA.subject], [1, 2, master.subject], 'the published version is still the live one')
  await publishTemplate(ownerA, a.id, await idOf(a), staff(a, 'owner'), NOW)
  listA = (await listTemplates(ownerA, a.id)).find((t) => t.key === 'final_checkin')!
  assert.deepEqual([listA.published, listA.draft, listA.modified], [2, null, true])

  const listB = (await listTemplates(followupClient(db, b.owner), b.id)).find((t) => t.key === 'final_checkin')!
  assert.deepEqual([listB.published, listB.subject, listB.modified], [1, master.subject, false], 'the other clinic is unchanged')
  assert.equal(master.body, masterBody)
  // Clinic B cannot edit or publish clinic A's template, even knowing its id.
  await assert.rejects(saveTemplateDraft(followupClient(db, b.owner), a.id, await idOf(a), { subject: 'x', preview: '', body: 'y' }, NOW), FollowupError)
  await assert.rejects(publishTemplate(followupClient(db, b.owner), a.id, await idOf(a), staff(b, 'owner'), NOW), FollowupError)

  // A receptionist drafts; publishing is the owner's. An invalid draft is not publishable by anyone.
  await saveTemplateDraft(followupClient(db, a.reception), a.id, await idOf(a), { subject: 'Тема', preview: '', body: 'Текст с непознато поле {{patient.diagnosis}} и достатъчна дължина.' }, NOW)
  await assert.rejects(publishTemplate(followupClient(db, a.reception), a.id, await idOf(a), staff(a), NOW))
  await assert.rejects(publishTemplate(ownerA, a.id, await idOf(a), staff(a, 'owner'), NOW), /is not a tag/)
  // Restoring the master starts a draft from it; history is never rewritten.
  await draftFrom(ownerA, a.id, await idOf(a), { master: true }, NOW)
  await publishTemplate(ownerA, a.id, await idOf(a), staff(a, 'owner'), NOW)
  const history = await rows<{ number: number; status: string }>(db, `select number, status from followup_template_versions where template_id = $1 order by number`, [await idOf(a)])
  assert.deepEqual(history, [{ number: 1, status: 'retired' }, { number: 2, status: 'retired' }, { number: 3, status: 'published' }])
})

test('a test goes to the member of staff only, marked as a test, and only when sending is switched on', async () => {
  const { db, provider } = await ready()
  const c = await clinic(db)
  await goLive(db, c, [])
  const owner = followupClient(db, c.owner)
  const template = (await rows<{ id: string }>(db, `select id from followup_templates where organization_id = $1 and key = 'post_consultation_checkin'`, [c.id]))[0].id
  const me = { id: c.owner, email: 'owner@staff.example.test' }
  await lead(db, c.id, { email: 'real.patient@example.test' })

  assert.equal(await sendTest(owner, c.id, template, me, NOW, provider, true), 'owner@staff.example.test')
  const sent = [...provider.sent.values()][0].message
  assert.equal(sent.to, 'owner@staff.example.test')
  assert.match(sent.subject, /^\[ТЕСТ\]/)
  assert.match(sent.html, /not sent to a patient/)
  assert.match(sent.text, /Здравейте, Мария,/, 'example values, not a real patient’s')
  const stored = await rows<{ is_test: boolean; lead_id: string | null; to_address: string; sent_by: string }>(db, `select is_test, lead_id, to_address, sent_by from followup_messages where organization_id = $1`, [c.id])
  assert.deepEqual(stored, [{ is_test: true, lead_id: null, to_address: 'owner@staff.example.test', sent_by: c.owner }])

  // Any switch off: refused with an explanation, and the provider is not asked.
  const calls = provider.calls
  await assert.rejects(sendTest(owner, c.id, template, me, NOW, provider, false), FollowupError)
  await assert.rejects(sendTest(owner, c.id, template, me, NOW, null, true), FollowupError)
  await setGlobalPause(db, true)
  await assert.rejects(sendTest(owner, c.id, template, me, NOW, provider, true), FollowupError)
  await setGlobalPause(db, false)
  await db.query(`update followup_settings set sending_enabled = false where organization_id = $1`, [c.id])
  await assert.rejects(sendTest(owner, c.id, template, me, NOW, provider, true), FollowupError)
  assert.equal(provider.calls, calls)
})

// ------------------------------------------------------------------ the clinic's language
test('the English library: the same thirteen entries, the same tags, no Cyrillic, and they pass their own rules', () => {
  assert.deepEqual(Object.keys(MASTER_TEXT_EN).sort(), MASTER_TEMPLATES.map((m) => m.key).sort())
  const tags = (t: { subject: string; preview: string; body: string }) => [...`${t.subject}\n${t.preview}\n${t.body}`.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)].map((m) => m[1]).sort()
  for (const m of MASTER_TEMPLATES) {
    const en = masterText(m, 'en')
    assert.deepEqual(templateErrors(en, m.purpose), [], m.key)
    assert.deepEqual(renderTemplate(en, SAMPLE_VALUES).missing, [], m.key)
    assert.doesNotMatch(`${en.subject}${en.preview}${en.body}`, /[а-яА-Я]/, m.key)
    assert.deepEqual(tags(en), tags(m), `${m.key} uses the same tags in both languages`)
    assert.equal(masterText(m, 'bg').body, m.body)
  }
  const anonymous = renderTemplate(masterText(MASTER_TEMPLATES[0], 'en'), { ...SAMPLE_VALUES, 'patient.first_name': '' })
  assert.match(anonymous.text, /^Hello,\n/)
})

test('task titles exist in both languages; a title a clinic wrote itself is left as written', () => {
  for (const t of TASK_TITLES) assert.ok(/[а-яА-Я]/.test(t.bg) && !/[а-яА-Я]/.test(t.en), t.en)
  for (const s of MASTER_SEQUENCES) {
    for (const step of masterSteps(s, 'en')) if (step.title) assert.doesNotMatch(step.title, /[а-яА-Я]/, s.key)
    assert.deepEqual(masterSteps(s, 'bg'), s.steps)
  }
  assert.equal(taskTitle('Личен разговор с пациента', 'en'), 'A personal conversation with the patient')
  assert.equal(taskTitle('Call Mrs Smith about her retainer', 'bg'), 'Call Mrs Smith about her retainer')
})

test('an English clinic gets the library in English, and its tasks are written in English', async () => {
  const { db } = await ready()
  const c = await clinic(db)
  await db.query(`update public.organizations set locale = 'en' where id = $1`, [c.id])
  const owner = followupClient(db, c.owner)
  await provisionClinic(owner, c.id)

  const templates = await listTemplates(owner, c.id)
  assert.equal(templates.length, 13)
  assert.ok(templates.every((t) => !/[а-яА-Я]/.test(t.subject + t.name) && !t.modified && t.draft === 1))
  assert.deepEqual(await rows(db, `select distinct locale from followup_templates where organization_id = $1`, [c.id]), [{ locale: 'en' }])
  const steps = (await listSequences(owner, c.id)).flatMap((s) => s.steps)
  assert.ok(steps.filter((s) => s.title).every((s) => !/[а-яА-Я]/.test(s.title!)))

  // A no-show: the engine's own task is in the clinic's language too.
  const l = await lead(db, c.id)
  const appointment = await book(db, c.id, l, at(1))
  await reconcile(owner, c.id, { userId: c.owner, source: 'staff' }, NOW)
  await appointmentStatus(db, appointment, 'no_show')
  await reconcile(owner, c.id, { userId: c.owner, source: 'staff' }, NOW)
  const titles = (await rows<{ title: string }>(db, `select title from followup_tasks where lead_id = $1`, [l])).map((t) => t.title)
  assert.ok(titles.includes('Call to rebook the consultation'), titles.join(' | '))
})

test('untouched drafts follow a change of language; wording the clinic edited or approved is left alone', async () => {
  const { db } = await ready()
  const c = await clinic(db)
  const owner = followupClient(db, c.owner)
  await provisionClinic(owner, c.id) // Bulgarian, as the clinic is
  const idOf = async (key: string) => (await rows<{ id: string }>(db, `select id from followup_templates where organization_id = $1 and key = $2`, [c.id, key]))[0].id
  const edited = 'Здравейте, {{patient.first_name}}, това е нашата собствена редакция на съобщението.'
  await saveTemplateDraft(owner, c.id, await idOf('final_checkin'), { subject: 'Наша тема — {{clinic.name}}', preview: '', body: edited }, NOW)
  await publishTemplate(owner, c.id, await idOf('pending_timing'), { userId: c.owner, source: 'staff' }, NOW)

  await db.query(`update public.organizations set locale = 'en' where id = $1`, [c.id])
  await provisionClinic(owner, c.id)
  await provisionClinic(owner, c.id) // again: changes nothing more

  const after = await listTemplates(owner, c.id)
  assert.equal(after.length, 13, 'no entry was added or lost')
  const by = (key: string) => after.find((t) => t.key === key)!
  assert.equal(by('enquiry_received').subject, MASTER_TEXT_EN.enquiry_received.subject)
  assert.equal(by('enquiry_received').modified, false)
  assert.equal(by('final_checkin').subject, 'Наша тема — {{clinic.name}}', 'an edited draft is the clinic’s')
  assert.equal(by('pending_timing').subject, MASTER_TEMPLATES.find((m) => m.key === 'pending_timing')!.subject, 'approved wording is never rewritten')
  assert.equal(by('pending_timing').modified, false)
  const versions = await rows<{ n: number }>(db, `select count(*)::int as n from followup_template_versions where organization_id = $1`, [c.id])
  assert.equal(versions[0].n, 13, 'no version was added')
  const steps = (await listSequences(owner, c.id)).flatMap((s) => s.steps)
  assert.ok(steps.filter((s) => s.title).every((s) => !/[а-яА-Я]/.test(s.title!)))
})

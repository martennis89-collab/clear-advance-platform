/**
 * What people do to a newsletter: keep the list, record permissions, prepare,
 * approve and schedule issues, and look after the library.
 *
 * Every function takes the Supabase client it should use. A Server Action
 * passes the signed-in user's client, so row level security and the guard
 * triggers of migration 0036 decide what it may touch; this file adds the
 * sentence a person reads when the database says no. Nothing here sends mail.
 *
 * Nothing in this folder logs a name, an address or message text.
 */
import { FollowupError as NewsletterError, getOrg, type Db, type OrgInfo } from '../followups/store'
import { zonedLocalToUtcIso } from '../datetime'
import { DEFAULT_DISCLAIMER, DEFAULT_INTRO, DEFAULT_SIGNOFF, DRAFT_ISSUES } from './content'
import { SLOT_CLASH_MS, isEmail, nextFreeSlot, normalizeEmail, type IssueRow, type L, type Locale, type NewsletterSettings, type SubscriberState } from './domain'
import { textErrors } from './render'

export { NewsletterError, getOrg }
export type { Db, OrgInfo }

export interface Actor {
  userId: string | null
  source: 'staff' | 'agency' | 'system' | 'subscriber' | 'provider'
}
export const SYSTEM: Actor = { userId: null, source: 'system' }

interface Result<T> {
  data: T | null
  error: { code?: string; message?: string } | null
}
const UNIQUE_VIOLATION = '23505'
const REFUSED = '42501'

const NOT_ALLOWED: L = { bg: 'Нямате право за това действие.', en: 'You are not allowed to do this.' }

/** Unwrap a query. A refusal by the database becomes a sentence; anything else an error that carries only a code. */
export async function must<T>(query: PromiseLike<Result<T>>, what: string, refused: L = NOT_ALLOWED): Promise<T> {
  const { data, error } = await query
  if (error?.code === REFUSED) throw new NewsletterError(refused)
  if (error) throw new Error(`newsletter: ${what} failed (${error.code ?? 'unknown'})`)
  return data as T
}

/**
 * An update or delete that must have touched a row. Row level security answers
 * "you may not" by matching nothing, with no error - so no row means refused.
 */
export async function mustChange(query: PromiseLike<Result<unknown[]>>, what: string, refused: L = NOT_ALLOWED): Promise<void> {
  const rows = await must<unknown[]>(query, what, refused)
  if (!rows?.length) throw new NewsletterError(refused)
}

/** Insert where "already there" is the expected answer to a repeated cause. True when a row was written. */
export async function insertOnce(db: Db, table: string, row: Record<string, unknown>, what: string): Promise<boolean> {
  const { error } = await db.from(table).insert(row)
  if (!error) return true
  if (error.code === UNIQUE_VIOLATION) return false
  if (error.code === REFUSED) throw new NewsletterError(NOT_ALLOWED)
  throw new Error(`newsletter: ${what} failed (${error.code ?? 'unknown'})`)
}

/** Codes and numbers only: `detail` never holds a name, an address or message text. */
export async function audit(db: Db, orgId: string, actor: Actor, action: string, objectType: string, objectId: string | null, detail: Record<string, unknown> = {}): Promise<void> {
  await must(
    db.from('newsletter_audit_events').insert({ organization_id: orgId, actor_user_id: actor.userId, actor_source: actor.source, action, object_type: objectType, object_id: objectId, detail }),
    'audit write',
  )
}

// ------------------------------------------------------------------ settings
export async function getSettings(db: Db, orgId: string): Promise<NewsletterSettings | null> {
  const row = await must<NewsletterSettings>(db.from('newsletter_settings').select('*').eq('organization_id', orgId).maybeSingle(), 'settings read')
  return row ? { ...row, brand: row.brand ?? {} } : null
}

/** The database half of the stop switch. Anything but an explicit "not paused" is paused. */
export async function globalPaused(db: Db): Promise<boolean> {
  const row = await must<{ sending_paused: boolean }>(db.from('newsletter_global').select('*').eq('id', true).maybeSingle(), 'global switch read')
  return row?.sending_paused !== false
}

export async function saveClinicSettings(
  db: Db,
  orgId: string,
  patch: Partial<Pick<NewsletterSettings, 'weekday' | 'send_minutes' | 'paused' | 'sender_reply_to' | 'approval_policy' | 'delegation_note' | 'click_tracking' | 'brand'>>,
  actor: Actor,
): Promise<void> {
  if (patch.brand?.color && !/^#[0-9a-fA-F]{6}$/.test(patch.brand.color)) {
    throw new NewsletterError({ bg: 'Цветът е шестцифрена стойност като #14524a.', en: 'The colour is a six-digit value such as #14524a.' })
  }
  if (patch.brand?.website && !/^https:\/\/[^\s<>"']{4,300}$/.test(patch.brand.website)) {
    throw new NewsletterError({ bg: 'Адресът на сайта трябва да започва с https://', en: 'The website address must start with https://' })
  }
  if (patch.sender_reply_to && !isEmail(patch.sender_reply_to)) {
    throw new NewsletterError({ bg: 'Адресът за отговор не е валиден.', en: 'The reply address is not valid.' })
  }
  if (patch.approval_policy === 'delegated' && !(patch.delegation_note ?? '').trim()) {
    throw new NewsletterError({
      bg: 'Запишете кой и кога е дал съгласие ClearAdvance да одобрява от името на клиниката.',
      en: 'Record who agreed, and when, that Clear Advance approves on behalf of the clinic.',
    })
  }
  await mustChange(
    db.from('newsletter_settings').update({ ...patch, updated_by: actor.userId }).eq('organization_id', orgId).select(),
    'settings update',
    { bg: 'Само собственик на клиниката може да промени това.', en: 'Only an owner of the clinic can change this.' },
  )
  await audit(db, orgId, actor, 'settings.changed', 'settings', null, { fields: Object.keys(patch) })
}

// ------------------------------------------------------------------ subscribers
export async function listSubscribers(db: Db, orgId: string): Promise<SubscriberState[]> {
  return (await must<SubscriberState[]>(db.from('newsletter_subscriber_state').select('*').eq('organization_id', orgId).order('created_at', { ascending: false }).limit(5000), 'subscriber read')) ?? []
}

export async function getSubscriber(db: Db, orgId: string, id: string): Promise<SubscriberState> {
  const row = await must<SubscriberState>(db.from('newsletter_subscriber_state').select('*').eq('organization_id', orgId).eq('id', id).maybeSingle(), 'subscriber read')
  if (!row) throw new NewsletterError({ bg: 'Абонатът не е намерен.', en: 'The subscriber was not found.' })
  return row
}

export type PermissionKind = 'opt_in' | 'legal_basis_documented' | 'review_required'

const EVIDENCE_NEEDED: L = {
  bg: 'Опишете откъде е разрешението: кога, как и с какъв текст човекът се е съгласил да получава бюлетина на клиниката.',
  en: "Say where the permission comes from: when, how and against what wording the person agreed to receive the clinic's newsletter.",
}

/**
 * Put a person on the clinic's list, with what is known about their permission.
 *
 * "Subscribed" needs evidence a person typed or a form supplied. Without it
 * the row is created as "review" - on file, and written to by nobody.
 */
export async function addSubscriber(
  db: Db,
  orgId: string,
  i: {
    email: string
    first_name?: string | null
    locale?: Locale
    lead_id?: string | null
    permission: PermissionKind
    evidence?: string | null
    source: 'form' | 'staff' | 'import'
    source_url?: string | null
    consent_text_version?: string | null
    source_form?: string | null
    occurred_at?: string
  },
  actor: Actor,
): Promise<{ id: string; created: boolean }> {
  const email = normalizeEmail(i.email)
  if (!isEmail(email)) throw new NewsletterError({ bg: 'Имейл адресът не е валиден.', en: 'The e-mail address is not valid.' })
  const evidence = (i.evidence ?? '').trim()
  if (i.permission !== 'review_required' && evidence.length < 10) throw new NewsletterError(EVIDENCE_NEEDED)

  const created = await insertOnce(
    db,
    'newsletter_subscribers',
    { organization_id: orgId, email_normalized: email, first_name: i.first_name?.trim().slice(0, 80) || null, locale: i.locale ?? 'bg', lead_id: i.lead_id ?? null, source: i.source },
    'subscriber write',
  )
  const row = await must<{ id: string }>(db.from('newsletter_subscribers').select('*').eq('organization_id', orgId).eq('email_normalized', email).maybeSingle(), 'subscriber read')
  if (!row) throw new Error('newsletter: subscriber not found after write')
  // Someone already on the list is not downgraded to "review" by being added again.
  if (created || i.permission !== 'review_required') {
    await recordPermission(db, orgId, row.id, { event_type: i.permission, evidence, source: i.source, source_url: i.source_url, source_form: i.source_form, consent_text_version: i.consent_text_version, occurred_at: i.occurred_at }, actor)
  }
  if (created) await audit(db, orgId, actor, 'subscriber.added', 'subscriber', row.id, { source: i.source, permission: i.permission })
  return { id: row.id, created }
}

export async function recordPermission(
  db: Db,
  orgId: string,
  subscriberId: string,
  i: { event_type: PermissionKind | 'withdrawn'; evidence?: string | null; source: 'form' | 'staff' | 'import' | 'unsubscribe_link' | 'provider' | 'system'; source_url?: string | null; source_form?: string | null; consent_text_version?: string | null; occurred_at?: string },
  actor: Actor,
): Promise<void> {
  const evidence = (i.evidence ?? '').trim()
  if ((i.event_type === 'opt_in' || i.event_type === 'legal_basis_documented') && evidence.length < 10) throw new NewsletterError(EVIDENCE_NEEDED)
  await must(
    db.from('newsletter_permission_events').insert({
      organization_id: orgId,
      subscriber_id: subscriberId,
      event_type: i.event_type,
      source: i.source,
      source_url: i.source_url?.slice(0, 500) || null,
      source_form: i.source_form?.slice(0, 120) || null,
      consent_text_version: i.consent_text_version?.slice(0, 80) || null,
      evidence: evidence.slice(0, 1000) || null,
      actor_user_id: actor.userId,
      ...(i.occurred_at ? { occurred_at: i.occurred_at } : {}),
    }),
    'permission write',
  )
  await audit(db, orgId, actor, `permission.${i.event_type}`, 'subscriber', subscriberId, { source: i.source })
}

/**
 * A visitor ticked the newsletter box on one of the clinic's forms.
 *
 * Called by lead intake, with the service role, for the clinic the form's API
 * key belongs to. It writes one thing: this clinic's subscriber and the
 * evidence - the exact wording shown, its version, the form and the moment.
 *
 * What it deliberately does not do:
 * - nothing when the clinic's newsletter module is off (returns 'module_off');
 * - nothing to any other clinic's list;
 * - it never lifts a stop. Someone who unsubscribed, bounced or complained and
 *   ticks the box again gets the new permission on file and stays stopped
 *   until a person at the clinic lifts it, with evidence (`resubscribe`).
 */
export async function subscribeFromForm(
  db: Db,
  orgId: string,
  i: { email: string; first_name?: string | null; lead_id?: string | null; wording: string; wording_version: string; form: string; url?: string | null },
  nowIso: string,
): Promise<'subscribed' | 'module_off' | 'still_stopped'> {
  const settings = await getSettings(db, orgId)
  if (!settings?.enabled) return 'module_off'
  const { id } = await addSubscriber(
    db,
    orgId,
    { email: i.email, first_name: i.first_name, lead_id: i.lead_id, permission: 'opt_in', evidence: i.wording, source: 'form', source_url: i.url, source_form: i.form, consent_text_version: i.wording_version, occurred_at: nowIso },
    { userId: null, source: 'subscriber' },
  )
  return (await getSubscriber(db, orgId, id)).status === 'subscribed' ? 'subscribed' : 'still_stopped'
}

/**
 * Stop writing to someone. 'unsubscribed' is the person's own wish, recorded
 * for them; 'manual' is the clinic's decision. Either holds until a person
 * lifts it.
 */
export async function stopSubscriber(db: Db, orgId: string, subscriberId: string, reason: 'unsubscribed' | 'manual', actor: Actor, source: 'staff' | 'unsubscribe_link' | 'provider' = 'staff'): Promise<boolean> {
  const sub = await must<{ id: string; email_hash: string }>(db.from('newsletter_subscribers').select('*').eq('organization_id', orgId).eq('id', subscriberId).maybeSingle(), 'subscriber read')
  if (!sub) throw new NewsletterError({ bg: 'Абонатът не е намерен.', en: 'The subscriber was not found.' })
  const written = await insertOnce(db, 'newsletter_suppressions', { organization_id: orgId, subscriber_id: sub.id, email_hash: sub.email_hash, reason, source, created_by: actor.userId }, 'suppression write')
  if (!written) return false
  if (reason === 'unsubscribed') {
    await recordPermission(db, orgId, sub.id, { event_type: 'withdrawn', source: source === 'staff' ? 'staff' : source }, actor)
  }
  await audit(db, orgId, actor, `subscriber.stopped`, 'subscriber', sub.id, { reason, source })
  return true
}

/**
 * Lift a stop the clinic or the person put there, when the person asks again.
 * A bounce or a complaint is never lifted from the application (the database
 * refuses), and lifting needs the same evidence a new subscription does.
 */
export async function resubscribe(db: Db, orgId: string, subscriberId: string, evidence: string, actor: Actor, nowIso: string): Promise<void> {
  if (evidence.trim().length < 10) throw new NewsletterError(EVIDENCE_NEEDED)
  const sub = await getSubscriber(db, orgId, subscriberId)
  if (sub.suppression === 'hard_bounce' || sub.suppression === 'complaint') {
    throw new NewsletterError({
      bg: 'Адресът е върнал писмо или е подал оплакване. Такова спиране не се вдига оттук.',
      en: 'The address bounced or complained. That kind of stop is not lifted from here.',
    })
  }
  const active = (await must<{ id: string; reason: string }[]>(
    db.from('newsletter_suppressions').select('*').eq('organization_id', orgId).eq('email_hash', sub.email_hash).is('lifted_at', null),
    'suppression read',
  )) ?? []
  for (const s of active) {
    await must(db.from('newsletter_suppressions').update({ lifted_at: nowIso, lifted_by: actor.userId }).eq('organization_id', orgId).eq('id', s.id), 'suppression lift')
  }
  await recordPermission(db, orgId, subscriberId, { event_type: 'opt_in', evidence, source: 'staff' }, actor)
  await audit(db, orgId, actor, 'subscriber.resubscribed', 'subscriber', subscriberId, { lifted: active.map((s) => s.reason) })
}

export async function setFrequency(db: Db, orgId: string, subscriberId: string, frequency: 'weekly' | 'fortnightly' | 'paused', actor: Actor): Promise<void> {
  await mustChange(db.from('newsletter_subscribers').update({ frequency, updated_at: new Date().toISOString() }).eq('organization_id', orgId).eq('id', subscriberId).select(), 'subscriber update')
  await audit(db, orgId, actor, 'subscriber.frequency', 'subscriber', subscriberId, { frequency })
}

/** Erase a person from the list. What stopped mail to their address stays, as a hash. */
export async function eraseSubscriber(db: Db, orgId: string, subscriberId: string, actor: Actor): Promise<void> {
  await getSubscriber(db, orgId, subscriberId)
  await mustChange(db.from('newsletter_subscribers').delete().eq('organization_id', orgId).eq('id', subscriberId).select(), 'subscriber erase', {
    bg: 'Само собственик на клиниката може да изтрие абонат.',
    en: 'Only an owner of the clinic can erase a subscriber.',
  })
  await audit(db, orgId, actor, 'subscriber.erased', 'subscriber', null, {})
}

/**
 * Bring the clinic's existing enquiries onto the list for REVIEW. Nobody
 * becomes a subscriber this way: an enquiry is not a permission, and the
 * "marketing" tick on a lead is about advertising cookies. Each person arrives
 * as "no permission on file" and stays excluded until a person records one.
 */
export async function importLeadsForReview(db: Db, orgId: string, actor: Actor): Promise<number> {
  const leads = (await must<{ id: string; name: string | null; email: string | null }[]>(db.from('leads').select('*').eq('organization_id', orgId).limit(5000), 'lead read')) ?? []
  const have = new Set((await listSubscribers(db, orgId)).map((s) => s.email_normalized))
  let added = 0
  for (const lead of leads) {
    const email = normalizeEmail(lead.email ?? '')
    if (!isEmail(email) || have.has(email)) continue
    have.add(email)
    const { created } = await addSubscriber(
      db,
      orgId,
      { email, first_name: lead.name?.trim().split(/\s+/)[0] ?? null, lead_id: lead.id, permission: 'review_required', evidence: 'enquiry_on_file_no_newsletter_permission', source: 'import' },
      actor,
    )
    if (created) added++
  }
  await audit(db, orgId, actor, 'subscriber.imported_for_review', 'subscriber', null, { added })
  return added
}

// ------------------------------------------------------------------ the library (platform)
export interface MasterRow {
  id: string
  key: string
  number: number
  locale: Locale
  topic: string
  title: string
  subject: string
  preview: string
  intro: string
  body: string
  sources: { label: string; note?: string; internal?: boolean }[]
  disclaimer: string
  editorial_status: 'draft' | 'in_review' | 'ready' | 'retired'
  medical_review_status: 'not_reviewed' | 'reviewed'
  reviewed_by_name: string | null
  reviewed_at: string | null
  valid_until: string | null
  version: number
  updated_at: string
}

/** Write the starting drafts that are not there yet. Drafts, unreviewed: nothing here approves anything. */
export async function seedLibrary(db: Db, actor: Actor): Promise<number> {
  let added = 0
  for (const d of DRAFT_ISSUES) {
    const written = await insertOnce(
      db,
      'newsletter_master_issues',
      {
        key: d.key,
        number: d.number,
        locale: 'bg',
        topic: d.topic,
        title: d.title,
        subject: d.subject,
        preview: d.preview,
        intro: DEFAULT_INTRO,
        body: d.body,
        sources: d.review.map((note) => ({ label: 'За проверка', note, internal: true })),
        disclaimer: DEFAULT_DISCLAIMER,
        updated_by: actor.userId,
      },
      'library write',
    )
    if (written) added++
  }
  return added
}

/**
 * Start a new article in the library: the next number, a draft, not reviewed.
 * It holds a placeholder body until someone writes it, and like every article
 * it reaches nobody until it is handed to a clinic, whose copy is then checked.
 */
export async function createMaster(db: Db, i: { title: string; topic: string }, actor: Actor): Promise<string> {
  const title = i.title.trim()
  if (title.length < 3) throw new NewsletterError({ bg: 'Напишете заглавие.', en: 'Write a title.' })
  const number = (await listMasters(db)).reduce((max, m) => Math.max(max, m.number), 0) + 1
  const key = `article_${number}_${Math.random().toString(36).slice(2, 8)}`
  await must(
    db.from('newsletter_master_issues').insert({
      key,
      number,
      locale: 'bg',
      topic: i.topic,
      title: title.slice(0, 200),
      subject: title.slice(0, 150),
      preview: '',
      intro: DEFAULT_INTRO,
      body: 'Напишете статията тук. Празен ред започва нов абзац.',
      sources: [],
      disclaimer: DEFAULT_DISCLAIMER,
      updated_by: actor.userId,
    }),
    'library write',
  )
  const row = await must<{ id: string }>(db.from('newsletter_master_issues').select('*').eq('key', key).maybeSingle(), 'library read')
  if (!row) throw new Error('newsletter: article not found after write')
  return row.id
}

export async function listMasters(db: Db): Promise<MasterRow[]> {
  return (await must<MasterRow[]>(db.from('newsletter_master_issues').select('*').order('number', { ascending: true }), 'library read')) ?? []
}

export async function getMaster(db: Db, id: string): Promise<MasterRow> {
  const row = await must<MasterRow>(db.from('newsletter_master_issues').select('*').eq('id', id).maybeSingle(), 'library read')
  if (!row) throw new NewsletterError({ bg: 'Статията не е намерена.', en: 'The article was not found.' })
  return row
}

/** Edit the article. The database puts a changed text back to "not reviewed". */
export async function saveMaster(db: Db, id: string, text: { title: string; subject: string; preview: string; body: string; disclaimer: string; topic?: string }, actor: Actor): Promise<void> {
  const errors = textErrors(`${text.subject}\n${text.preview}\n${text.body}\n${text.disclaimer}`)
  if (errors.length) throw new NewsletterError(errors[0])
  await must(
    db.from('newsletter_master_issues').update({
      title: text.title.trim().slice(0, 200),
      subject: text.subject.trim().slice(0, 150),
      preview: text.preview.trim().slice(0, 200),
      body: text.body.slice(0, 12000),
      disclaimer: text.disclaimer.trim().slice(0, 600),
      ...(text.topic ? { topic: text.topic } : {}),
      updated_by: actor.userId,
    }).eq('id', id),
    'library update',
  )
}

/**
 * Where an article stands editorially. "Ready" is Clear Advance's own decision
 * that the text is finished: no reviewer is named and none is required
 * (Martin, 31 December 2026). What checks an issue is the clinic and Clear
 * Advance approving or disapproving the clinic's copy.
 */
export async function setMasterStatus(db: Db, id: string, status: 'draft' | 'in_review' | 'ready' | 'retired', actor: Actor): Promise<void> {
  await must(db.from('newsletter_master_issues').update({ editorial_status: status, updated_by: actor.userId }).eq('id', id), 'library update')
}

// ------------------------------------------------------------------ a clinic's issues
const ISSUE_NOT_FOUND: L = { bg: 'Изданието не е намерено.', en: 'The issue was not found.' }

export async function listIssues(db: Db, orgId: string): Promise<IssueRow[]> {
  return (await must<IssueRow[]>(db.from('newsletter_issues').select('*').eq('organization_id', orgId).order('number', { ascending: true }), 'issue read')) ?? []
}

export async function getIssue(db: Db, orgId: string, id: string): Promise<IssueRow> {
  const row = await must<IssueRow>(db.from('newsletter_issues').select('*').eq('organization_id', orgId).eq('id', id).maybeSingle(), 'issue read')
  if (!row) throw new NewsletterError(ISSUE_NOT_FOUND)
  return row
}

/**
 * Give a clinic its copy of a library article, or bring an unlocked copy up to
 * the library's current text. The clinic's own intro and sign-off are kept.
 */
export async function adoptMaster(db: Db, orgId: string, masterId: string, actor: Actor): Promise<string> {
  // The sign-off a new copy starts with: the clinic's own default, or the standard one. An existing copy keeps its own.
  const { data: own } = await db.from('newsletter_settings').select('*').eq('organization_id', orgId).maybeSingle()
  const signoff = (own as { brand?: { signoff?: string } } | null)?.brand?.signoff?.trim() || DEFAULT_SIGNOFF
  const { data, error } = await db.rpc('newsletter_adopt_master', { p_org: orgId, p_master: masterId, p_signoff: signoff })
  if (error?.code === REFUSED) {
    throw new NewsletterError({ bg: 'Това издание е насрочено или изпратено и запазва текста си.', en: 'This issue is scheduled or sent and keeps the text it has.' })
  }
  if (error) throw new Error(`newsletter: adopt failed (${error.code ?? 'unknown'})`)
  // PostgREST answers a scalar function with the value; a row set with rows.
  const id = typeof data === 'string' ? data : (data as { newsletter_adopt_master?: string }[] | null)?.[0]?.newsletter_adopt_master
  if (!id) throw new Error('newsletter: adopt returned nothing')
  // Not read back: an agency user who is not assigned to the clinic may hand it an article without seeing its issues.
  await audit(db, orgId, actor, 'issue.adopted', 'issue', id, {})
  return id
}

/** The clinic's own words around the article. Changing them is a new version and needs approving again. */
export async function saveIssueText(db: Db, orgId: string, id: string, text: { intro: string; signoff: string }, actor: Actor): Promise<void> {
  const errors = textErrors(`${text.intro}\n${text.signoff}`)
  if (errors.length) throw new NewsletterError(errors[0])
  const before = await getIssue(db, orgId, id)
  await mustChange(
    db.from('newsletter_issues').update({ intro: text.intro.slice(0, 1500), signoff: text.signoff.slice(0, 400) }).eq('organization_id', orgId).eq('id', id).select(),
    'issue update',
    { bg: 'Изпратено или изпращащо се издание не може да се променя.', en: 'An issue that is being sent or was sent cannot be changed.' },
  )
  const after = await getIssue(db, orgId, id)
  if (after.version !== before.version) await audit(db, orgId, actor, 'issue.edited', 'issue', id, { from_version: before.version, to_version: after.version, was: before.status })
}

async function move(db: Db, orgId: string, id: string, patch: Record<string, unknown>, refused: L): Promise<void> {
  await mustChange(db.from('newsletter_issues').update(patch).eq('organization_id', orgId).eq('id', id).select(), 'issue update', refused)
}

export async function submitForApproval(db: Db, orgId: string, id: string, actor: Actor): Promise<void> {
  const issue = await getIssue(db, orgId, id)
  if (issue.status !== 'draft') return
  await move(db, orgId, id, { status: 'needs_approval' }, NOT_ALLOWED)
  await audit(db, orgId, actor, 'issue.submitted', 'issue', id, { version: issue.version })
}

const WHO_CHECKS: L = {
  bg: 'Одобрява или не одобрява само клиниката (собственик или администратор) или нейният мениджър от Clear Advance.',
  en: 'Only the clinic (an owner or admin) or its Clear Advance manager approves or disapproves an issue.',
}

/**
 * A person approves exactly the version on screen. The database records who,
 * when, which version, and whether it was the clinic or Clear Advance.
 *
 * Approval is not what lets an issue go: an unchecked issue with a send time
 * is approved automatically at that time. A person's approval says someone
 * looked; a later edit removes it.
 */
export async function approveIssue(db: Db, orgId: string, id: string, version: number, actor: Actor): Promise<void> {
  const issue = await getIssue(db, orgId, id)
  if (issue.version !== version) {
    throw new NewsletterError({ bg: 'Текстът е променен, откакто отворихте страницата. Прегледайте го отново.', en: 'The text changed since you opened the page. Review it again.' })
  }
  if (issue.status === 'disapproved') {
    throw new NewsletterError({ bg: 'Изданието е неодобрено. Първо го върнете, след това го одобрете.', en: 'The issue is disapproved. Take it up again first, then approve it.' })
  }
  if (!['draft', 'needs_approval', 'approved', 'scheduled', 'paused'].includes(issue.status)) return
  if (issue.approved_version === issue.version) return
  const status = issue.status === 'draft' || issue.status === 'needs_approval' ? { status: 'approved' } : {}
  await move(db, orgId, id, { approved_version: version, ...status }, WHO_CHECKS)
  await audit(db, orgId, actor, 'issue.approved', 'issue', id, { version })
}

/**
 * A person says no to this clinic's copy. It loses its send time, is never
 * approved automatically, and stays that way until a person takes it up
 * again. Other clinics' copies of the same article are other rows and are
 * not touched.
 */
export async function disapproveIssue(db: Db, orgId: string, id: string, reason: string | null, actor: Actor): Promise<void> {
  const issue = await getIssue(db, orgId, id)
  if (issue.status === 'disapproved') return
  if (!['draft', 'needs_approval', 'approved', 'scheduled', 'paused'].includes(issue.status)) {
    throw new NewsletterError({ bg: 'Изпратено или отменено издание не може да бъде неодобрено.', en: 'An issue that was sent or cancelled cannot be disapproved.' })
  }
  await move(db, orgId, id, { status: 'disapproved', disapproval_reason: reason?.trim().slice(0, 500) || null }, WHO_CHECKS)
  // Whether a reason was given, never the reason: that is the clinic's own text.
  await audit(db, orgId, actor, 'issue.disapproved', 'issue', id, { version: issue.version, was: issue.status, reason_given: !!reason?.trim() })
}

/**
 * Take a disapproved issue up again: an explicit act by a person. It comes
 * back unchecked, on the clinic's next free weekly slot.
 */
export async function takeUpIssue(db: Db, orgId: string, id: string, actor: Actor, nowIso: string): Promise<string> {
  const issue = await getIssue(db, orgId, id)
  if (issue.status !== 'disapproved') {
    throw new NewsletterError({ bg: 'Изданието не е неодобрено.', en: 'The issue is not disapproved.' })
  }
  const org = await getOrg(db, orgId)
  const settings = await getSettings(db, orgId)
  const taken = (await listIssues(db, orgId)).filter((other) => other.id !== id && other.status === 'scheduled').map((other) => other.send_at)
  const sendAt = nextFreeSlot(nowIso, settings?.weekday ?? 2, settings?.send_minutes ?? 600, org.timezone, taken)
  await move(db, orgId, id, { status: 'scheduled', send_at: sendAt, timezone: org.timezone }, WHO_CHECKS)
  await audit(db, orgId, actor, 'issue.taken_up', 'issue', id, { send_at: sendAt, version: issue.version })
  return sendAt
}

/**
 * Give an issue its time, or change it. It does not have to be approved: an
 * unchecked issue may hold a time, and is approved automatically at that time
 * if nobody has approved or disapproved it. `local` is the clinic's wall clock
 * ("2026-11-24T10:00"); it is stored as the UTC instant it means in the
 * clinic's zone. Without `local`, the clinic's next weekly slot is used.
 */
export async function scheduleIssue(db: Db, orgId: string, id: string, local: string | null, actor: Actor, nowIso: string): Promise<string> {
  const issue = await getIssue(db, orgId, id)
  if (!['draft', 'needs_approval', 'approved', 'scheduled'].includes(issue.status)) {
    throw new NewsletterError({
      bg: 'Това издание не може да бъде насрочено в сегашното си състояние. Неодобрено издание първо се връща; издание на пауза се продължава.',
      en: 'This issue cannot be scheduled in its current state. A disapproved issue is taken up again first; a paused one is resumed.',
    })
  }
  const org = await getOrg(db, orgId)
  const settings = await getSettings(db, orgId)
  const others = (await listIssues(db, orgId)).filter((other) => other.id !== id && other.status === 'scheduled' && other.send_at)
  // With no time given: the clinic's next weekly slot that nothing else holds.
  const sendAt = local
    ? zonedLocalToUtcIso(local, org.timezone)
    : nextFreeSlot(nowIso, settings?.weekday ?? 2, settings?.send_minutes ?? 600, org.timezone, others.map((other) => other.send_at))
  if (!sendAt || Date.parse(sendAt) <= Date.parse(nowIso)) {
    throw new NewsletterError({ bg: 'Изберете дата и час в бъдещето.', en: 'Choose a date and time in the future.' })
  }
  const clash = others.find((other) => Math.abs(Date.parse(other.send_at!) - Date.parse(sendAt)) < SLOT_CLASH_MS)
  if (clash) {
    throw new NewsletterError({ bg: `По това време вече е насрочено издание №${clash.number}.`, en: `Issue no. ${clash.number} is already scheduled around that time.` })
  }
  await move(db, orgId, id, { status: 'scheduled', send_at: sendAt, timezone: org.timezone }, NOT_ALLOWED)
  await audit(db, orgId, actor, 'issue.scheduled', 'issue', id, { send_at: sendAt, timezone: org.timezone, version: issue.version })
  return sendAt
}

export async function pauseIssue(db: Db, orgId: string, id: string, actor: Actor): Promise<void> {
  const issue = await getIssue(db, orgId, id)
  if (issue.status !== 'scheduled') return
  await move(db, orgId, id, { status: 'paused' }, NOT_ALLOWED)
  await audit(db, orgId, actor, 'issue.paused', 'issue', id, {})
}

/** Back on the calendar if its time is still ahead; otherwise without a time, waiting for a person to give it one. */
export async function resumeIssue(db: Db, orgId: string, id: string, actor: Actor, nowIso: string): Promise<void> {
  const issue = await getIssue(db, orgId, id)
  if (issue.status !== 'paused') return
  const ahead = !!issue.send_at && Date.parse(issue.send_at) > Date.parse(nowIso)
  const approved = issue.approved_version === issue.version
  await move(db, orgId, id, ahead ? { status: 'scheduled' } : { status: approved ? 'approved' : 'draft', send_at: null }, NOT_ALLOWED)
  await audit(db, orgId, actor, 'issue.resumed', 'issue', id, { rescheduling_needed: !ahead })
}

export async function cancelIssue(db: Db, orgId: string, id: string, actor: Actor): Promise<void> {
  const issue = await getIssue(db, orgId, id)
  if (!['approved', 'scheduled', 'paused', 'draft', 'needs_approval'].includes(issue.status)) return
  await move(db, orgId, id, { status: 'cancelled', send_at: null, approved_version: null }, NOT_ALLOWED)
  await audit(db, orgId, actor, 'issue.cancelled', 'issue', id, { was: issue.status })
}

/** A cancelled issue can be taken up again; it starts over unchecked and without a time. */
export async function reopenIssue(db: Db, orgId: string, id: string, actor: Actor): Promise<void> {
  const issue = await getIssue(db, orgId, id)
  if (issue.status !== 'cancelled') return
  await move(db, orgId, id, { status: 'draft', approved_version: null }, NOT_ALLOWED)
  await audit(db, orgId, actor, 'issue.reopened', 'issue', id, {})
}

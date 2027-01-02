/**
 * The newsletter's rules, with no I/O: who is written to and why, what stands
 * between an issue and being sent, when "Tuesday at ten" is, and how a rate is
 * counted.
 *
 * Two things this file is strict about. A person is written to because a
 * permission for this clinic's newsletter is on file, and for no other reason:
 * nothing here looks at a lead's pipeline status. And a number is never made
 * up: a rate with nothing to divide by is "no data", not zero.
 */
import { zonedLocalToUtcIso } from '../datetime'
import { addDays, localDate, type L, type Locale } from '../followups/domain'

export type { L, Locale }

// ------------------------------------------------------------------ subscribers
export type SubscriberStatus = 'subscribed' | 'review_required' | 'unsubscribed' | 'bounced' | 'complained' | 'suppressed'

/** One row of the view `newsletter_subscriber_state` (migration 0036). */
export interface SubscriberState {
  id: string
  organization_id: string
  lead_id: string | null
  email_normalized: string
  email_hash: string
  first_name: string | null
  locale: Locale
  frequency: 'weekly' | 'fortnightly' | 'paused'
  source: 'form' | 'staff' | 'import'
  created_at: string
  permission: 'opt_in' | 'legal_basis_documented' | 'review_required' | 'withdrawn' | null
  permission_source: string | null
  permission_evidence: string | null
  permission_at: string | null
  suppression: 'unsubscribed' | 'hard_bounce' | 'complaint' | 'manual' | 'do_not_contact' | null
  suppressed_at: string | null
  do_not_contact: boolean
  status: SubscriberStatus
}

export const STATUS_LABELS: Record<SubscriberStatus, L> = {
  subscribed: { bg: 'Абониран', en: 'Subscribed' },
  review_required: { bg: 'Няма разрешение — за преглед', en: 'No permission on file — review' },
  unsubscribed: { bg: 'Отписан', en: 'Unsubscribed' },
  bounced: { bg: 'Невалиден адрес', en: 'Address bounced' },
  complained: { bg: 'Оплакване за спам', en: 'Spam complaint' },
  suppressed: { bg: 'Спрян', en: 'Stopped' },
}

/** Why one person is, or is not, written to for one issue. */
export type Reason =
  | 'eligible'
  | 'complaint'
  | 'hard_bounce'
  | 'unsubscribed'
  | 'manual_stop'
  | 'do_not_contact'
  | 'invalid_email'
  | 'no_permission'
  | 'needs_opt_in'
  | 'other_language'
  | 'paused_by_subscriber'
  | 'fortnightly_off_week'
  | 'already_sent'

export const REASON_LABELS: Record<Reason, L> = {
  eligible: { bg: 'Има записано разрешение за бюлетина на клиниката', en: "A permission for this clinic's newsletter is on file" },
  complaint: { bg: 'Отбелязал е предишно писмо като спам', en: 'Marked an earlier e-mail as spam' },
  hard_bounce: { bg: 'Адресът е върнал писмо като невалиден', en: 'The address rejected an earlier e-mail as invalid' },
  unsubscribed: { bg: 'Отписал се е от бюлетина', en: 'Unsubscribed from the newsletter' },
  manual_stop: { bg: 'Спрян от екипа на клиниката', en: "Stopped by the clinic's team" },
  do_not_contact: { bg: 'Отбелязано „не търсете“ в картона', en: 'Marked “do not contact” on the patient record' },
  invalid_email: { bg: 'Адресът не е валиден имейл', en: 'The address is not a valid e-mail address' },
  no_permission: { bg: 'Няма записано разрешение за бюлетин', en: 'No permission for the newsletter is on file' },
  needs_opt_in: { bg: 'Записано е друго основание, но не и собствено искане на човека', en: "Another basis is on file, but not the person's own request" },
  other_language: { bg: 'Избрал е друг език', en: 'Chose another language' },
  paused_by_subscriber: { bg: 'Сам е спрял временно бюлетина', en: 'Paused the newsletter themselves' },
  fortnightly_off_week: { bg: 'Получава през седмица — тази не е негова', en: 'Receives every other week — not this one' },
  already_sent: { bg: 'Това издание вече му е изпратено', en: 'Already sent this issue' },
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
export const isEmail = (value: string): boolean => value.length <= 254 && EMAIL.test(value)
export const normalizeEmail = (value: string): string => value.trim().toLowerCase()

const WEEK_MS = 7 * 86_400_000
/** Monday 5 January 1970, so a week index changes at the start of a Monday (UTC). */
const FIRST_MONDAY_MS = 4 * 86_400_000

/**
 * Whether a fortnightly subscriber is due in the week of `sendAtIso`. Half of
 * them fall on even weeks and half on odd, decided by the address hash, so the
 * answer for one person and one week is always the same.
 */
export function fortnightlyDue(emailHash: string, sendAtIso: string): boolean {
  const week = Math.floor((Date.parse(sendAtIso) - FIRST_MONDAY_MS) / WEEK_MS)
  const parity = parseInt(emailHash.slice(0, 2), 16) % 2
  return ((week % 2) + 2) % 2 === parity
}

/**
 * The one rule for "is this person written to for this issue". The order is
 * the order of seriousness, so the reason shown is the strongest one.
 *
 * Note what is not an argument: the lead's status. Lost, booked, in treatment
 * or finished neither grants nor removes a place on the list.
 */
export function decide(
  subscriber: SubscriberState,
  issue: { locale: Locale; send_at: string },
  alreadySent: boolean,
): { eligible: boolean; reason: Reason } {
  const no = (reason: Reason) => ({ eligible: false, reason })
  if (subscriber.suppression === 'complaint') return no('complaint')
  if (subscriber.suppression === 'hard_bounce') return no('hard_bounce')
  if (subscriber.suppression === 'unsubscribed' || subscriber.permission === 'withdrawn') return no('unsubscribed')
  if (subscriber.suppression === 'manual') return no('manual_stop')
  if (subscriber.suppression === 'do_not_contact' || subscriber.do_not_contact) return no('do_not_contact')
  if (!isEmail(subscriber.email_normalized)) return no('invalid_email')
  // The person's own request, and nothing in its place: the mail provider's
  // terms require recipients who "explicitly opted in".
  if (subscriber.permission === 'legal_basis_documented') return no('needs_opt_in')
  if (subscriber.permission !== 'opt_in') return no('no_permission')
  if (subscriber.locale !== issue.locale) return no('other_language')
  if (subscriber.frequency === 'paused') return no('paused_by_subscriber')
  if (subscriber.frequency === 'fortnightly' && !fortnightlyDue(subscriber.email_hash, issue.send_at)) return no('fortnightly_off_week')
  if (alreadySent) return no('already_sent')
  return { eligible: true, reason: 'eligible' }
}

// ------------------------------------------------------------------ issues
export type IssueStatus = 'draft' | 'needs_approval' | 'approved' | 'scheduled' | 'sending' | 'sent' | 'paused' | 'cancelled' | 'failed' | 'disapproved'

export const ISSUE_STATUS_LABELS: Record<IssueStatus, L> = {
  draft: { bg: 'Без дата', en: 'Not scheduled' },
  needs_approval: { bg: 'Без дата', en: 'Not scheduled' },
  approved: { bg: 'Одобрено — без дата', en: 'Approved — not scheduled' },
  disapproved: { bg: 'Неодобрено — няма да бъде изпратено', en: 'Disapproved — will not be sent' },
  scheduled: { bg: 'Насрочено', en: 'Scheduled' },
  sending: { bg: 'Изпраща се', en: 'Sending' },
  sent: { bg: 'Изпратено', en: 'Sent' },
  paused: { bg: 'На пауза', en: 'Paused' },
  cancelled: { bg: 'Отменено', en: 'Cancelled' },
  failed: { bg: 'Неуспешно', en: 'Failed' },
}

export interface IssueRow {
  id: string
  organization_id: string
  master_issue_id: string | null
  master_version: number | null
  reviewed_by_name: string | null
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
  signoff: string
  version: number
  status: IssueStatus
  approved_version: number | null
  approved_by: string | null
  approved_at: string | null
  /** 'clinic': its owner or admin. 'martin': the assigned Clear Advance manager. 'auto': nobody checked it by its send time. 'delegated' is read from older rows only. */
  approval_kind: 'clinic' | 'delegated' | 'martin' | 'auto' | null
  disapproved_by: string | null
  disapproved_at: string | null
  disapproval_kind: 'clinic' | 'martin' | null
  disapproval_reason: string | null
  send_at: string | null
  timezone: string | null
  sent_snapshot: Record<string, unknown> | null
  sending_started_at: string | null
  sent_at: string | null
  created_at: string
  updated_at: string
}

export interface NewsletterSettings {
  organization_id: string
  enabled: boolean
  sending_enabled: boolean
  paused: boolean
  sender_from: string | null
  sender_reply_to: string | null
  sender_verified: boolean
  weekday: number
  send_minutes: number
  approval_policy: 'clinic' | 'delegated'
  delegation_note: string | null
  click_tracking: boolean
  brand: { phone?: string; website?: string; address?: string; color?: string; footer?: string; signoff?: string }
}

/**
 * Whether a person has looked at exactly this version, said no to it, or
 * nobody has done either. Kept apart from where the issue is (its status):
 * an unchecked issue can hold a send time, and that is the point - if it is
 * still unchecked when its time comes, it is approved automatically then.
 */
export type CheckState = 'approved' | 'disapproved' | 'unchecked'

export function checkState(issue: Pick<IssueRow, 'status' | 'approved_version' | 'version'>): CheckState {
  if (issue.status === 'disapproved') return 'disapproved'
  return issue.approved_version === issue.version ? 'approved' : 'unchecked'
}

/** How long after its scheduled moment an unchecked issue may still be approved by silence. */
export const AUTO_APPROVE_WINDOW_MS = 30 * 60_000

export const APPROVAL_KIND_LABELS: Record<NonNullable<IssueRow['approval_kind']>, L> = {
  clinic: { bg: 'от клиниката', en: 'by the clinic' },
  martin: { bg: 'от Clear Advance', en: 'by Clear Advance' },
  delegated: { bg: 'от Clear Advance', en: 'by Clear Advance' },
  auto: { bg: 'автоматично — никой не го беше проверил до часа на изпращане', en: 'automatically — nobody had checked it by its send time' },
}

/** The check state in words, for the status an issue is in. Shown wherever the status is. */
export function checkLabel(issue: Pick<IssueRow, 'status' | 'approved_version' | 'version' | 'approval_kind'>): L {
  const state = checkState(issue)
  if (state === 'disapproved') return { bg: 'Неодобрено — няма да бъде изпратено, докато някой не го върне', en: 'Disapproved — will not be sent unless someone takes it up again' }
  if (issue.status === 'sent' || issue.status === 'sending' || issue.status === 'failed') {
    return issue.approval_kind === 'auto'
      ? { bg: 'Одобрено автоматично в часа на изпращане', en: 'Approved automatically at send time' }
      : { bg: 'Одобрено от човек', en: 'Approved by a person' }
  }
  if (state === 'approved') return { bg: 'Одобрено от човек', en: 'Approved by a person' }
  if (issue.status === 'scheduled') {
    return { bg: 'Непроверено — ще бъде одобрено автоматично в часа на изпращане, ако никой не го спре', en: 'Unchecked — will be approved automatically at send time unless someone stops it' }
  }
  return { bg: 'Непроверено', en: 'Unchecked' }
}

/** What stands between an issue and reaching anyone. Empty means it can be sent. */
export type Blocker =
  | 'not_scheduled'
  | 'no_sender'
  | 'sender_unverified'
  | 'sending_off'
  | 'clinic_paused'
  | 'global_paused'
  | 'env_off'
  | 'no_provider'

export const BLOCKER_LABELS: Record<Blocker, L> = {
  not_scheduled: { bg: 'Не е избрана дата и час.', en: 'No date and time has been chosen.' },
  no_sender: { bg: 'Няма зададен адрес на подател.', en: 'No sender address is set.' },
  sender_unverified: { bg: 'Домейнът на подателя не е проверен.', en: "The sender's domain has not been verified." },
  sending_off: { bg: 'Изпращането не е включено за тази клиника.', en: 'Sending is not switched on for this clinic.' },
  clinic_paused: { bg: 'Клиниката е спряла бюлетина на пауза.', en: 'The clinic has paused the newsletter.' },
  global_paused: { bg: 'Изпращането е спряно за всички клиники.', en: 'Sending is stopped for every clinic.' },
  env_off: { bg: 'Изпращането е изключено в системата.', en: 'Sending is switched off in the system.' },
  no_provider: { bg: 'Липсва ключ за пощенския доставчик.', en: 'The mail provider key is missing.' },
}

export function sendBlockers(c: {
  issue: Pick<IssueRow, 'status' | 'send_at'>
  settings: NewsletterSettings | null
  globalPaused: boolean
  envOn: boolean
  providerReady: boolean
}): Blocker[] {
  const out: Blocker[] = []
  // Not here: whether a person approved it. An unchecked issue is not blocked -
  // it is approved automatically when it is claimed for sending - and a
  // disapproved one holds no time, so it is "not scheduled".
  if (!c.issue.send_at || !['scheduled', 'sending'].includes(c.issue.status)) out.push('not_scheduled')
  if (!c.settings?.sender_from) out.push('no_sender')
  else if (!c.settings.sender_verified) out.push('sender_unverified')
  if (!c.settings?.sending_enabled) out.push('sending_off')
  if (c.settings?.paused) out.push('clinic_paused')
  if (c.globalPaused) out.push('global_paused')
  // With the flag off there is deliberately no provider; saying both would be saying one thing twice.
  if (!c.envOn) out.push('env_off')
  else if (!c.providerReady) out.push('no_provider')
  return out
}

/** The actions an issue allows, before anyone's role is considered. */
export function issueActions(issue: Pick<IssueRow, 'status' | 'approved_version' | 'version'>): {
  edit: boolean; approve: boolean; disapprove: boolean; takeUp: boolean; schedule: boolean; pause: boolean; resume: boolean; cancel: boolean
} {
  const { status } = issue
  const open = ['draft', 'needs_approval', 'approved', 'scheduled', 'paused'].includes(status)
  return {
    edit: open || status === 'cancelled' || status === 'disapproved',
    approve: open && checkState(issue) === 'unchecked',
    disapprove: open,
    takeUp: status === 'disapproved',
    schedule: ['draft', 'needs_approval', 'approved', 'scheduled'].includes(status),
    pause: status === 'scheduled',
    resume: status === 'paused',
    cancel: open,
  }
}

// ------------------------------------------------------------------ time
export const WEEKDAYS: L[] = [
  { bg: 'Понеделник', en: 'Monday' },
  { bg: 'Вторник', en: 'Tuesday' },
  { bg: 'Сряда', en: 'Wednesday' },
  { bg: 'Четвъртък', en: 'Thursday' },
  { bg: 'Петък', en: 'Friday' },
  { bg: 'Събота', en: 'Saturday' },
  { bg: 'Неделя', en: 'Sunday' },
]

export const minutesToHHMM = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

export function hhmmToMinutes(value: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(value)
  if (!m) return null
  const minutes = Number(m[1]) * 60 + Number(m[2])
  return Number(m[1]) < 24 && Number(m[2]) < 60 ? minutes : null
}

/** 1 = Monday ... 7 = Sunday, for a calendar date. */
const isoWeekday = (date: string): number => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1

/**
 * The clinic's next weekly slot after `nowIso`, as a UTC instant.
 *
 * Worked out on the clinic's own calendar: "Tuesday 10:00 in Sofia" is 08:00
 * UTC in winter and 07:00 UTC in summer, and it is the wall clock the clinic
 * chose that stays fixed.
 */
export function nextSlot(nowIso: string, weekday: number, minutes: number, timeZone: string): string {
  const today = localDate(nowIso, timeZone)
  for (let ahead = 0; ahead <= 8; ahead++) {
    const date = addDays(today, ahead)
    if (isoWeekday(date) !== weekday) continue
    const instant = zonedLocalToUtcIso(`${date}T${minutesToHHMM(minutes)}`, timeZone)
    if (instant && Date.parse(instant) > Date.parse(nowIso)) return instant
  }
  // Unreachable: eight days ahead always contains the weekday in the future.
  throw new Error('newsletter: no slot found')
}

/** Two issues this close together are the same slot: a clinic sends one issue a week. */
export const SLOT_CLASH_MS = 6 * 3_600_000

/**
 * The clinic's next weekly slot that no other issue already holds. What an
 * unscheduled issue is offered, so the offer is one that can be accepted.
 */
export function nextFreeSlot(nowIso: string, weekday: number, minutes: number, timeZone: string, taken: (string | null)[]): string {
  const held = taken.filter((t): t is string => !!t).map((t) => Date.parse(t))
  let cursor = nowIso
  for (let week = 0; week < 60; week++) {
    const slot = nextSlot(cursor, weekday, minutes, timeZone)
    if (!held.some((t) => Math.abs(t - Date.parse(slot)) < SLOT_CLASH_MS)) return slot
    cursor = slot
  }
  return nextSlot(nowIso, weekday, minutes, timeZone)
}

/** "вторник, 24 ноември 2026 г., 10:00 ч. (Europe/Sofia)" - always with the zone, so nobody has to guess. */
export function formatWhen(iso: string, timeZone: string, locale: Locale): string {
  const text = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'bg-BG', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone,
  }).format(new Date(iso))
  return `${text} (${timeZone})`
}

export const formatDay = (iso: string, timeZone: string, locale: Locale): string =>
  new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'bg-BG', { day: 'numeric', month: 'short', year: 'numeric', timeZone }).format(new Date(iso))

// ------------------------------------------------------------------ analytics
/** A count over what it is a share of. `pct` is null when there is nothing to divide by. */
export interface Rate {
  n: number
  of: number
  pct: number | null
}
export const rate = (n: number, of: number): Rate => ({ n, of, pct: of > 0 ? Math.round((n / of) * 1000) / 10 : null })
export const showRate = (r: Rate): string => (r.pct === null ? '—' : `${r.pct}% (${r.n}/${r.of})`)

export interface DeliveryRow {
  id: string
  organization_id: string
  issue_id: string
  subscriber_id: string | null
  email_hash: string
  to_address: string | null
  issue_version: number
  from_address: string
  subject: string
  status: 'queued' | 'accepted' | 'delivered' | 'bounced' | 'complained' | 'failed'
  provider: string | null
  provider_id: string | null
  attempts: number
  failure: string | null
  queued_at: string
  accepted_at: string | null
  delivered_at: string | null
  bounced_at: string | null
  complained_at: string | null
  first_click_at: string | null
  first_open_at: string | null
  unsubscribed_at: string | null
}

export interface Totals {
  /** People the issue was addressed to: one row each. */
  intended: number
  /** Handed to the provider at least once. */
  attempted: number
  /** The provider took the message. Not the same as delivered. */
  accepted: number
  /** The provider reported the recipient's mail server took it. */
  delivered: number
  bounced: number
  complained: number
  failed: number
  unsubscribed: number
  /** People who clicked at least once - people, not clicks. Null when click tracking is off. */
  clickers: number | null
  /** People with at least one recorded open. Unreliable; shown second. */
  openers: number
  deliveryRate: Rate
  bounceRate: Rate
  complaintRate: Rate
  unsubscribeRate: Rate
  clickRate: Rate | null
}

/** Every figure counts people (one delivery row is one person and one issue), never raw events. */
export function totals(rows: DeliveryRow[], o: { clickTracking: boolean }): Totals {
  const count = (test: (d: DeliveryRow) => boolean) => rows.reduce((n, d) => n + (test(d) ? 1 : 0), 0)
  const accepted = count((d) => !!d.accepted_at)
  const delivered = count((d) => !!d.delivered_at)
  const bounced = count((d) => !!d.bounced_at)
  const complained = count((d) => !!d.complained_at)
  const unsubscribed = count((d) => !!d.unsubscribed_at)
  const clickers = o.clickTracking ? count((d) => !!d.first_click_at) : null
  return {
    intended: rows.length,
    attempted: count((d) => d.attempts > 0),
    accepted,
    delivered,
    bounced,
    complained,
    failed: count((d) => d.status === 'failed'),
    unsubscribed,
    clickers,
    openers: count((d) => !!d.first_open_at),
    deliveryRate: rate(delivered, accepted),
    bounceRate: rate(bounced, accepted),
    complaintRate: rate(complained, delivered),
    unsubscribeRate: rate(unsubscribed, delivered),
    clickRate: clickers === null ? null : rate(clickers, delivered),
  }
}

export const METRIC_DEFINITIONS: { key: string; label: L; text: L }[] = [
  { key: 'intended', label: { bg: 'Адресирани', en: 'Intended' }, text: { bg: 'Хора, за които изданието е било предназначено в момента на изпращане.', en: 'People the issue was addressed to at the moment of sending.' } },
  { key: 'accepted', label: { bg: 'Приети от доставчика', en: 'Accepted by the provider' }, text: { bg: 'Доставчикът е поел писмото. Това още не означава, че е доставено.', en: 'The mail provider took the message. This does not yet mean it was delivered.' } },
  { key: 'delivered', label: { bg: 'Доставени', en: 'Delivered' }, text: { bg: 'Доставчикът е потвърдил, че пощенският сървър на получателя е приел писмото. Дял = доставени / приети.', en: "The provider confirmed the recipient's mail server took the message. Rate = delivered / accepted." } },
  { key: 'bounced', label: { bg: 'Върнати', en: 'Bounced' }, text: { bg: 'Адресът е отхвърлил писмото окончателно. Дял = върнати / приети.', en: 'The address rejected the message for good. Rate = bounced / accepted.' } },
  { key: 'complained', label: { bg: 'Оплаквания', en: 'Complaints' }, text: { bg: 'Получателят е отбелязал писмото като спам. Дял = оплаквания / доставени.', en: 'The recipient marked the message as spam. Rate = complaints / delivered.' } },
  { key: 'unsubscribed', label: { bg: 'Отписани', en: 'Unsubscribes' }, text: { bg: 'Хора, отписали се от връзката в това издание. Дял = отписани / доставени.', en: 'People who unsubscribed from the link in that issue. Rate = unsubscribes / delivered.' } },
  { key: 'clickers', label: { bg: 'Кликнали', en: 'Clicked' }, text: { bg: 'Уникални хора, кликнали поне веднъж — не брой кликвания. CTR = кликнали / доставени. Отчита се само ако проследяването е включено; автоматични проверки на връзки от пощенски системи може да завишат числото.', en: 'Unique people who clicked at least once — not a count of clicks. CTR = clicked / delivered. Counted only when tracking is switched on; automatic link checks by mail systems can inflate it.' } },
  { key: 'openers', label: { bg: 'Отваряния', en: 'Opens' }, text: { bg: 'Ненадежден показател: пощенските програми отварят писма автоматично или скриват отварянето. Не е доказателство, че някой е прочел писмото.', en: 'An unreliable figure: mail programs open messages automatically or hide the open. It is not evidence that anyone read the message.' } },
]

export interface DateRange {
  from: string
  to: string
  label: L
}

/**
 * The period to report on, as UTC instants bounding whole days of the clinic's
 * calendar. `to` is exclusive: the start of the day after the last one shown.
 */
export function dateRange(nowIso: string, timeZone: string, q: { days?: string; from?: string; to?: string }): DateRange {
  const DAY = /^\d{4}-\d{2}-\d{2}$/
  const today = localDate(nowIso, timeZone)
  const start = (date: string) => zonedLocalToUtcIso(`${date}T00:00`, timeZone) ?? `${date}T00:00:00.000Z`
  if (q.from && q.to && DAY.test(q.from) && DAY.test(q.to) && q.from <= q.to) {
    return { from: start(q.from), to: start(addDays(q.to, 1)), label: { bg: `${q.from} – ${q.to}`, en: `${q.from} – ${q.to}` } }
  }
  const days = q.days === '7' || q.days === '90' ? Number(q.days) : 30
  return {
    from: start(addDays(today, -(days - 1))),
    to: start(addDays(today, 1)),
    label: { bg: `Последните ${days} дни`, en: `Last ${days} days` },
  }
}

/** The period of the same length immediately before, for "compared with". */
export function previousRange(range: DateRange): { from: string; to: string } {
  const length = Date.parse(range.to) - Date.parse(range.from)
  return { from: new Date(Date.parse(range.from) - length).toISOString(), to: range.from }
}

export const within = (iso: string | null, range: { from: string; to: string }): boolean =>
  !!iso && iso >= range.from && iso < range.to

/** A topic is compared only when enough people received it for the comparison to mean something. */
export const MIN_COHORT = 30

export interface Growth {
  added: number
  /** Where the new subscribers' permissions came from: the clinic's form, its staff, an import. */
  bySource: Record<string, number>
  unsubscribed: number
  bounced: number
  complained: number
  net: number
}

export function growth(
  permissionEvents: { subscriber_id: string; event_type: string; occurred_at: string; source?: string }[],
  suppressions: { reason: string; created_at: string }[],
  range: { from: string; to: string },
): Growth {
  // A person counts once, under the source of their first request in the period.
  const first = new Map<string, string>()
  for (const e of [...permissionEvents].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))) {
    if (e.event_type === 'opt_in' && within(e.occurred_at, range) && !first.has(e.subscriber_id)) first.set(e.subscriber_id, e.source ?? 'staff')
  }
  const added = first.size
  const bySource: Record<string, number> = {}
  for (const source of first.values()) bySource[source] = (bySource[source] ?? 0) + 1
  const stopped = (reason: string) => suppressions.filter((s) => s.reason === reason && within(s.created_at, range)).length
  const unsubscribed = stopped('unsubscribed')
  const bounced = stopped('hard_bounce')
  const complained = stopped('complaint')
  return { added, bySource, unsubscribed, bounced, complained, net: added - unsubscribed - bounced - complained }
}

/** Monday-to-Sunday buckets on the clinic's calendar, oldest first. */
export function weeklyTrend(rows: DeliveryRow[], range: { from: string; to: string }, timeZone: string): { week: string; delivered: number; clickers: number; unsubscribed: number }[] {
  const mondayOf = (iso: string) => {
    const date = localDate(iso, timeZone)
    return addDays(date, -(isoWeekday(date) - 1))
  }
  const buckets = new Map<string, { week: string; delivered: number; clickers: number; unsubscribed: number }>()
  for (let cursor = mondayOf(range.from); cursor < localDate(range.to, timeZone); cursor = addDays(cursor, 7)) {
    buckets.set(cursor, { week: cursor, delivered: 0, clickers: 0, unsubscribed: 0 })
  }
  for (const d of rows) {
    if (!within(d.queued_at, range)) continue
    const bucket = buckets.get(mondayOf(d.queued_at))
    if (!bucket) continue
    if (d.delivered_at) bucket.delivered++
    if (d.first_click_at) bucket.clickers++
    if (d.unsubscribed_at) bucket.unsubscribed++
  }
  return [...buckets.values()]
}

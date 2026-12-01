/**
 * Follow-up sequences as data: a trigger, steps with delays, and the stages
 * that end the journey. No code and no free-form conditions: a step may be
 * limited to recorded reasons, nothing else.
 *
 * `sendBlockedBy` at the bottom is the single place that decides whether a step
 * may be sent, and it is asked at the moment of sending, not when the step was
 * scheduled. Its default answer is no.
 */
import { FU_REASONS, isPurpose, type FuPurpose, type L, type LeadState } from './domain'

export const FU_TRIGGERS = [
  { key: 'new_enquiry', bg: 'Постъпва ново запитване', en: 'A new enquiry arrives' },
  { key: 'consultation_booked', bg: 'Записва се консултация', en: 'A consultation is booked' },
  { key: 'consultation_no_show', bg: 'Клиниката отбелязва неявяване', en: 'The clinic records a no-show' },
  { key: 'decision_pending', bg: 'Клиниката отбелязва „обмисля“', en: 'The clinic records “decision pending”' },
  { key: 'treatment_accepted', bg: 'Клиниката отбелязва „прие лечението“', en: 'The clinic records “treatment accepted”' },
  { key: 'callback_date', bg: 'Пациентът е поискал контакт на определена дата', en: 'The patient asked to be contacted on a date' },
  { key: 'marketing_opt_in', bg: 'Пациентът се съгласява на маркетинг', en: 'The patient opts in to marketing' },
] as const
export type FuTrigger = (typeof FU_TRIGGERS)[number]['key']
export const triggerLabel = (k: string, locale: 'bg' | 'en'): string => {
  const trigger = FU_TRIGGERS.find((t) => t.key === k)
  return trigger ? trigger[locale] : k
}

export interface SeqStep {
  kind: 'send' | 'task'
  /** Days after the enrolment (or, with `before_appointment`, days before the booked consultation). */
  delay_days: number
  before_appointment?: boolean
  template_key?: string
  task_kind?: string
  title?: string
  /** Limit the step to these recorded reasons. Empty or absent: every reason. */
  reasons?: string[]
}

export interface SequenceDef {
  key: string
  name: L
  purpose: FuPurpose
  trigger: FuTrigger
  steps: SeqStep[]
  exits: string[]
  /** Only leads with one of these recorded reasons enter. Absent: all. */
  reasons?: string[]
  text: L
}

const AFTER_DECISION = ['treatment_accepted', 'treatment_started', 'closed_not_proceeding', 'consultation_booked']

/**
 * The default journeys every clinic receives - as drafts. A clinic reviews the
 * wording, confirms the basis for the purpose and switches each one on itself.
 *
 * "Enquiry not booked" sends nothing: the patient already gets the immediate
 * confirmation from lib/patient-email.ts, and a second "we received your
 * enquiry" a few minutes later would be a duplicate. It only reminds the team.
 */
export const MASTER_SEQUENCES: readonly SequenceDef[] = [
  {
    key: 'inquiry_unbooked', name: { bg: 'Запитване без записан час', en: 'Enquiry not booked' }, purpose: 'service', trigger: 'new_enquiry',
    text: { bg: 'Напомня на екипа да се обади отново, докато няма записан час. Не изпраща нищо на пациента.', en: 'Reminds the team to call again while nothing is booked. Sends nothing to the patient.' },
    exits: ['contacted', 'consultation_booked', 'closed_not_proceeding', 'treatment_started'],
    steps: [
      { kind: 'task', delay_days: 1, task_kind: 'callback', title: 'Второ обаждане по запитването' },
      { kind: 'task', delay_days: 3, task_kind: 'callback', title: 'Последно обаждане по запитването' },
    ],
  },
  {
    key: 'consultation_reminders', name: { bg: 'Записана консултация', en: 'Consultation booked' }, purpose: 'service', trigger: 'consultation_booked',
    text: { bg: 'Потвърждава часа и напомня на пациента предишния ден.', en: 'Confirms the appointment and reminds the patient the day before.' },
    exits: ['consultation_attended', 'consultation_cancelled', 'consultation_no_show', 'closed_not_proceeding'],
    steps: [
      { kind: 'send', delay_days: 0, template_key: 'appointment_confirmation' },
      { kind: 'send', delay_days: 1, before_appointment: true, template_key: 'appointment_reminder' },
    ],
  },
  {
    key: 'no_show', name: { bg: 'Неявяване', en: 'Did not attend' }, purpose: 'service', trigger: 'consultation_no_show',
    text: { bg: 'Учтива покана за нов час, след това обаждане.', en: 'A polite invitation to rebook, then a call.' },
    exits: ['consultation_booked', 'closed_not_proceeding', 'treatment_started'],
    steps: [
      { kind: 'send', delay_days: 0, template_key: 'no_show_rebooking' },
      { kind: 'task', delay_days: 2, task_kind: 'callback', title: 'Обаждане за нов час за консултация' },
    ],
  },
  {
    key: 'consultation_pending', name: { bg: 'Обмисля след консултация', en: 'Decision pending' }, purpose: 'follow_up', trigger: 'decision_pending',
    text: { bg: 'Ден 1: проверка. Ден 4: според записаната причина. Ден 10: личен разговор. Ден 21: последно съобщение.', en: 'Day 1 check-in, day 4 by the recorded reason, day 10 a personal call, day 21 a last note.' },
    exits: AFTER_DECISION,
    steps: [
      { kind: 'send', delay_days: 1, template_key: 'post_consultation_checkin' },
      { kind: 'send', delay_days: 4, template_key: 'pending_questions', reasons: ['questions', 'concerns'] },
      { kind: 'send', delay_days: 4, template_key: 'pending_timing', reasons: ['timing', 'time_to_decide', 'another_person'] },
      { kind: 'send', delay_days: 4, template_key: 'pending_general', reasons: ['comparing', 'unknown', 'other'] },
      { kind: 'task', delay_days: 10, task_kind: 'human_follow_up', title: 'Личен разговор с пациента' },
      { kind: 'send', delay_days: 21, template_key: 'final_checkin' },
    ],
  },
  {
    key: 'pending_finance', name: { bg: 'Финансови притеснения', en: 'Financial concerns' }, purpose: 'follow_up', trigger: 'decision_pending', reasons: ['finance'],
    text: { bg: 'Насочва към информацията на самата клиника за плащане. Системата не изписва условия.', en: "Points to the clinic's own payment information. No terms are written by the software." },
    exits: AFTER_DECISION,
    steps: [
      { kind: 'send', delay_days: 1, template_key: 'post_consultation_checkin' },
      { kind: 'send', delay_days: 4, template_key: 'pending_finance' },
      { kind: 'task', delay_days: 10, task_kind: 'human_follow_up', title: 'Обаждане относно начините на плащане' },
    ],
  },
  {
    key: 'accepted_not_started', name: { bg: 'Прието, началото не е потвърдено', en: 'Accepted, start not confirmed' }, purpose: 'service', trigger: 'treatment_accepted',
    text: { bg: 'Напомняне към екипа да уговори дата за начало. Не е убеждаване: пациентът вече е решил.', en: 'A reminder to the team to agree a start date. Not persuasion: the patient has already decided.' },
    exits: ['treatment_started', 'decision_pending', 'treatment_proposed', 'consultation_attended', 'closed_not_proceeding'],
    steps: [
      { kind: 'task', delay_days: 5, task_kind: 'readiness', title: 'Уточнете готовността за започване' },
      { kind: 'task', delay_days: 14, task_kind: 'readiness', title: 'Датата за начало още не е уговорена — обадете се на пациента' },
    ],
  },
  {
    key: 'later_requested_contact', name: { bg: 'Поискан по-късен контакт', en: 'Contact requested later' }, purpose: 'follow_up', trigger: 'callback_date',
    text: { bg: 'Едно съобщение на датата, която пациентът е поискал.', en: 'One message on the date the patient asked for.' },
    exits: AFTER_DECISION,
    steps: [{ kind: 'send', delay_days: 0, template_key: 'later_contact' }],
  },
  {
    key: 'education_nurture', name: { bg: 'Дългосрочна полезна информация', en: 'Long-term educational notes' }, purpose: 'marketing', trigger: 'marketing_opt_in',
    text: { bg: 'Само за хора, които изрично са се съгласили на маркетинг. Никога не започва само от запитване.', en: 'Only for people who explicitly opted in to marketing. Never starts from an enquiry alone.' },
    exits: ['treatment_started', 'closed_not_proceeding'],
    steps: [
      { kind: 'send', delay_days: 14, template_key: 'nurture_education' },
      { kind: 'send', delay_days: 60, template_key: 'nurture_education' },
    ],
  },
]

/** Untrusted input to steps, or the reason they are not acceptable. */
export function cleanSteps(raw: unknown, templateKeys: Set<string>): SeqStep[] | L {
  if (!Array.isArray(raw) || raw.length < 1) return { bg: 'Една поредица има поне една стъпка.', en: 'A sequence needs at least one step.' }
  if (raw.length > 12) return { bg: 'Една поредица има най-много дванадесет стъпки.', en: 'A sequence can have at most twelve steps.' }
  const out: SeqStep[] = []
  for (const r of raw) {
    const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>
    const d = Number(o.delay_days)
    if (o.kind !== 'send' && o.kind !== 'task') return { bg: 'Всяка стъпка изпраща съобщение или създава задача.', en: 'Each step sends a message or creates a task.' }
    if (!Number.isInteger(d) || d < 0 || d > 365) return { bg: 'Изчакването е цяло число дни между 0 и 365.', en: 'The delay is a whole number of days between 0 and 365.' }
    const reasons = Array.isArray(o.reasons) ? o.reasons.filter((x): x is string => FU_REASONS.some((q) => q.key === x)) : []
    if (o.kind === 'send') {
      if (typeof o.template_key !== 'string' || !templateKeys.has(o.template_key)) return { bg: 'Изберете шаблон за всяка стъпка със съобщение.', en: 'Choose a template for each message step.' }
      out.push({ kind: 'send', delay_days: d, template_key: o.template_key, ...(o.before_appointment === true ? { before_appointment: true } : {}), ...(reasons.length ? { reasons } : {}) })
    } else {
      const title = typeof o.title === 'string' ? o.title.trim().slice(0, 160) : ''
      if (title.length < 3) return { bg: 'Опишете задачата.', en: 'Say what the task is.' }
      out.push({ kind: 'task', delay_days: d, task_kind: typeof o.task_kind === 'string' ? o.task_kind.slice(0, 40) : 'human_follow_up', title, ...(reasons.length ? { reasons } : {}) })
    }
  }
  return out
}

export const stepApplies = (s: SeqStep, reason: string | null): boolean =>
  !s.reasons?.length || (!!reason && s.reasons.includes(reason))

/** Minutes since midnight in a time zone. */
export function localMinutes(iso: string, tz: string): number {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(iso))
  return (Number(p.find((x) => x.type === 'hour')!.value) % 24) * 60 + Number(p.find((x) => x.type === 'minute')!.value)
}

/** True inside the hours when nothing is sent (for example 20:00 to 09:00). */
export const inQuietHours = (iso: string, tz: string, from: number, to: number): boolean => {
  const m = localMinutes(iso, tz)
  return from === to ? false : from > to ? m >= from || m < to : m >= from && m < to
}

/** The next moment sending is allowed: the same instant when outside quiet hours, otherwise the end of them. */
export function nextAllowed(iso: string, tz: string, from: number, to: number): string {
  if (!inQuietHours(iso, tz, from, to)) return iso
  const m = localMinutes(iso, tz)
  const wait = (to - m + 1440) % 1440 || 1440
  return new Date(Date.parse(iso) + wait * 60_000).toISOString()
}

/** Why a step was not sent. Stored as the code; shown through SKIP_LABELS. Never prose, never patient data. */
export type SkipCode =
  | 'env_off'
  | 'global_pause'
  | 'org_sending_off'
  | 'clinic_paused'
  | 'no_provider'
  | 'no_sender'
  | 'purpose_not_approved'
  | 'sequence_not_live'
  | 'not_enrolled'
  | 'do_not_contact'
  | 'lead_paused'
  | 'outcome_unconfirmed'
  | 'moved_on'
  | 'reply_waiting'
  | 'no_address'
  | 'suppressed'
  | 'no_permission'
  | 'no_published_template'
  | 'missing_tags'
  | 'step_gone'
  | 'provider_failed'

export const SKIP_LABELS: Record<SkipCode, L> = {
  env_off: { bg: 'Изпращането е изключено за цялата система.', en: 'Sending is switched off for this environment.' },
  global_pause: { bg: 'Clear Advance е спрял временно всички съобщения.', en: 'All sending is paused by Clear Advance.' },
  org_sending_off: { bg: 'Изпращането не е включено за тази клиника.', en: 'Sending is not switched on for this clinic.' },
  clinic_paused: { bg: 'Клиниката е спряла временно проследяването.', en: 'The clinic has paused its follow-ups.' },
  no_provider: { bg: 'Няма настроен доставчик на имейл.', en: 'No mail provider is configured.' },
  no_sender: { bg: 'Няма потвърден подател за клиниката.', en: "The clinic's sender identity is not configured." },
  purpose_not_approved: { bg: 'Клиниката не е одобрила този вид съобщения.', en: 'The clinic has not approved this kind of message.' },
  sequence_not_live: { bg: 'Поредицата не е активна.', en: 'The sequence is not live.' },
  not_enrolled: { bg: 'Запитването вече не е в тази поредица.', en: 'The lead is no longer in this sequence.' },
  do_not_contact: { bg: 'Запитването е отбелязано с „не търсете“.', en: 'The lead is marked “do not contact”.' },
  lead_paused: { bg: 'Проследяването е спряно за това запитване.', en: 'Follow-ups are paused for this lead.' },
  outcome_unconfirmed: { bg: 'Резултатът от консултацията не е потвърден.', en: 'The consultation outcome is not confirmed.' },
  moved_on: { bg: 'Запитването е продължило напред: съобщението вече не е уместно.', en: 'The lead has moved on: this message no longer applies.' },
  reply_waiting: { bg: 'Пациентът е писал и чака човек.', en: 'The patient wrote and is waiting for a person.' },
  no_address: { bg: 'Няма имейл адрес.', en: 'There is no e-mail address.' },
  suppressed: { bg: 'Адресът е в списъка „не изпращай“ на клиниката.', en: "The address is on the clinic's do-not-send list." },
  no_permission: { bg: 'Няма записано съгласие за този вид съобщения.', en: 'No recorded permission for this kind of message.' },
  no_published_template: { bg: 'Шаблонът няма публикувана версия.', en: 'The template has no published version.' },
  missing_tags: { bg: 'Липсва информация, нужна за съобщението.', en: 'Information the message needs is missing.' },
  step_gone: { bg: 'Стъпката вече не съществува.', en: 'The step no longer exists.' },
  provider_failed: { bg: 'Доставчикът отказа три пъти.', en: 'The provider failed three times.' },
}

export interface SendFacts {
  /** FOLLOWUP_SENDING is exactly "true". */
  envOn: boolean
  /** followup_global.sending_paused. */
  globalPause: boolean
  /** followup_settings.sending_enabled. */
  orgSending: boolean
  clinicPaused: boolean
  hasProvider: boolean
  /** organizations.patient_email_from is set. */
  hasSender: boolean
  purpose: string
  purposeApproved: boolean
  sequenceLive: boolean
  enrolmentActive: boolean
  state: LeadState
  needsOutcome: boolean
  exits: string[]
  permission: boolean
  suppressed: boolean
  hasAddress: boolean
  templatePublished: boolean
  missingTags: string[]
  replyWaiting: boolean
}

/**
 * Whether a step may be sent, decided at the moment of sending. Returns the
 * reason it may not - the first that applies, most serious first - or null.
 * Anything unclear is a no.
 */
export function sendBlockedBy(f: SendFacts): SkipCode | null {
  if (!f.envOn) return 'env_off'
  if (f.globalPause) return 'global_pause'
  if (!f.orgSending) return 'org_sending_off'
  if (f.clinicPaused) return 'clinic_paused'
  if (!f.hasProvider) return 'no_provider'
  if (!f.hasSender) return 'no_sender'
  if (!isPurpose(f.purpose) || !f.purposeApproved) return 'purpose_not_approved'
  if (!f.sequenceLive) return 'sequence_not_live'
  if (!f.enrolmentActive) return 'not_enrolled'
  if (f.state.do_not_contact) return 'do_not_contact'
  if (f.state.paused) return 'lead_paused'
  if (f.state.outcome_unconfirmed || f.needsOutcome) return 'outcome_unconfirmed'
  if (f.exits.includes(f.state.stage)) return 'moved_on'
  if (f.replyWaiting || f.state.awaiting_staff) return 'reply_waiting'
  if (!f.hasAddress) return 'no_address'
  if (f.suppressed) return 'suppressed'
  if (!f.permission) return 'no_permission'
  if (!f.templatePublished) return 'no_published_template'
  if (f.missingTags.length) return 'missing_tags'
  return null
}

/**
 * The task titles the default sequences and the engine put in front of the
 * team, in both languages. A title is stored as text on the task, so it is
 * chosen in the clinic's language at the moment it is written.
 */
export const TASK_TITLES: readonly L[] = [
  { bg: 'Второ обаждане по запитването', en: 'Second call about the enquiry' },
  { bg: 'Последно обаждане по запитването', en: 'Last call about the enquiry' },
  { bg: 'Обаждане за нов час за консултация', en: 'Call to rebook the consultation' },
  { bg: 'Личен разговор с пациента', en: 'A personal conversation with the patient' },
  { bg: 'Обаждане относно начините на плащане', en: 'Call about the ways to pay' },
  { bg: 'Уточнете готовността за започване', en: 'Check readiness to start' },
  { bg: 'Датата за начало още не е уговорена — обадете се на пациента', en: 'No start date agreed yet — call the patient' },
  { bg: 'Свържете се с пациента на датата, която е поискал', en: 'Contact the patient on the date they asked for' },
  { bg: 'Уговорете дата за начало с пациента', en: 'Agree a start date with the patient' },
  { bg: 'Отбележете какво се случи на консултацията', en: 'Record what happened at the consultation' },
  { bg: 'Отговорете на съобщението на пациента', en: "Reply to the patient's message" },
  { bg: 'Проследяване', en: 'Follow-up' },
  { bg: 'Съобщение не беше изпратено: липсват данни', en: 'A message was not sent: details are missing' },
  { bg: 'Съобщение не беше изпратено: няма записано съгласие', en: 'A message was not sent: no permission is on record' },
  { bg: 'Съобщение не можа да бъде доставено след три опита', en: 'A message could not be delivered after three attempts' },
]

/** A known task title in the clinic's language; anything a clinic wrote itself is returned untouched. */
export function taskTitle(title: string, locale: string): string {
  const known = TASK_TITLES.find((t) => t.bg === title || t.en === title)
  return known ? (locale === 'en' ? known.en : known.bg) : title
}

/** The steps of a default sequence with their task titles in the clinic's language. */
export const masterSteps = (def: SequenceDef, locale: string): SeqStep[] =>
  def.steps.map((s) => (s.title ? { ...s, title: taskTitle(s.title, locale) } : s))

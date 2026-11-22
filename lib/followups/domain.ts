/**
 * Follow-up lifecycle of a lead, from an enquiry to a confirmed treatment start.
 * Pure rules, no I/O.
 *
 * Where a lead stands is NOT decided here. The pipeline already knows new,
 * booked, attended, won and lost, and the appointments table knows no-show and
 * cancelled; the view `followup_lead_state` (migration 0034) puts those together
 * with what the clinic recorded after the consultation and yields one `stage`.
 * This file names those stages and holds the rules for the four things only the
 * follow-up module records: proposed, deciding (and why), accepted, started.
 *
 * Two things it is strict about. An outcome nobody recorded is "not confirmed":
 * a state of its own that asks the clinic a question, never a guess that the
 * patient did not start. And clinical decisions are the clinic's: nothing here
 * infers a stage from a date or from silence.
 */

export type Locale = 'bg' | 'en'
/** Clinic-facing text is Bulgarian first; an English organisation sees English. */
export interface L {
  bg: string
  en: string
}
export const say = (text: L, locale: Locale): string => (locale === 'en' ? text.en : text.bg)

export const FU_STAGES = [
  { key: 'new_enquiry', bg: 'Ново запитване', en: 'New enquiry' },
  { key: 'contacted', bg: 'Осъществен контакт', en: 'Contacted' },
  { key: 'consultation_booked', bg: 'Записана консултация', en: 'Consultation booked' },
  { key: 'consultation_attended', bg: 'Консултацията е проведена', en: 'Consultation attended' },
  { key: 'consultation_cancelled', bg: 'Консултацията е отказана', en: 'Consultation cancelled' },
  { key: 'consultation_no_show', bg: 'Не се яви', en: 'Did not attend' },
  { key: 'treatment_proposed', bg: 'Предложено лечение', en: 'Treatment proposed' },
  { key: 'decision_pending', bg: 'Обмисля', en: 'Decision pending' },
  { key: 'treatment_accepted', bg: 'Прие лечението', en: 'Treatment accepted' },
  { key: 'treatment_started', bg: 'Лечението е започнало', en: 'Treatment started' },
  { key: 'closed_not_proceeding', bg: 'Не продължава', en: 'Not proceeding' },
] as const
export type FuStage = (typeof FU_STAGES)[number]['key']
export const isFuStage = (k: unknown): k is FuStage => FU_STAGES.some((s) => s.key === k)
export const stageLabel = (k: string, locale: Locale): string => {
  const stage = FU_STAGES.find((s) => s.key === k)
  return stage ? stage[locale] : k
}
export const CLOSED: readonly string[] = ['treatment_started', 'closed_not_proceeding']

/** The stages at which the consultation has happened and the clinic records what came of it. */
const AFTER_CONSULTATION: readonly string[] = [
  'consultation_attended',
  'treatment_proposed',
  'decision_pending',
  'treatment_accepted',
  'treatment_started',
]
/** How far along each of those is, to tell a step forward from a correction. */
const RANK: Record<string, number> = {
  consultation_attended: 0,
  treatment_proposed: 1,
  decision_pending: 2,
  treatment_accepted: 3,
  treatment_started: 4,
}

export const FU_REASONS = [
  { key: 'finance', bg: 'Цена или начин на плащане', en: 'Price or financing concerns' },
  { key: 'time_to_decide', bg: 'Нужно е време за решение', en: 'Needs time to decide' },
  { key: 'comparing', bg: 'Сравнява с други клиники', en: 'Comparing other clinics' },
  { key: 'timing', bg: 'Моментът не е подходящ', en: 'Timing or personal circumstances' },
  { key: 'questions', bg: 'Има въпроси без отговор', en: 'Unanswered questions' },
  { key: 'concerns', bg: 'Притеснения относно лечението', en: 'Treatment concerns' },
  { key: 'another_person', bg: 'Чака мнението на друг човек', en: 'Waiting for another person' },
  { key: 'unknown', bg: 'Причината не е известна', en: 'Unknown reason' },
  { key: 'other', bg: 'Друго', en: 'Other' },
] as const
export type FuReason = (typeof FU_REASONS)[number]['key']
export const isReason = (k: unknown): k is FuReason => FU_REASONS.some((r) => r.key === k)
export const reasonLabel = (k: string | null | undefined, locale: Locale): string => {
  const reason = FU_REASONS.find((r) => r.key === k)
  return reason ? reason[locale] : ''
}

/** One row of `followup_lead_state`, as far as the rules need it. */
export interface LeadState {
  stage: string
  lead_status: string
  reason: string | null
  callback_on: string | null
  accepted_on: string | null
  started_on: string | null
  /** Stored when the sweep asked the clinic. `needsOutcome` is the live reading. */
  outcome_unconfirmed: boolean
  paused: boolean
  do_not_contact: boolean
  awaiting_staff: boolean
  appointment_at: string | null
  appointment_status: string | null
}

/**
 * A consultation time has passed and the appointment is still "scheduled": the
 * clinic owes an outcome. Read from the facts every time, so it is true the
 * moment the hour passes and false the moment someone answers.
 */
export const needsOutcome = (s: LeadState, nowIso: string): boolean =>
  s.stage === 'consultation_booked' &&
  s.appointment_status === 'scheduled' &&
  !!s.appointment_at &&
  Date.parse(s.appointment_at) < Date.parse(nowIso)

/** What the follow-up module itself records. Everything else is the pipeline's. */
export type OutcomeTarget =
  | 'consultation_attended'
  | 'treatment_proposed'
  | 'decision_pending'
  | 'treatment_accepted'
  | 'treatment_started'

export interface Outcome {
  to: string
  reason?: string | null
  callback_on?: string | null
  /** The date it happened, YYYY-MM-DD in the clinic's calendar. Today when absent. */
  on?: string | null
  /** Going back is a correction and has to say what was wrong. */
  correction?: boolean
  note?: string
}

/** The columns of `lead_followups` an outcome may change. */
export interface OutcomePatch {
  post_stage: 'treatment_proposed' | 'decision_pending' | null
  reason: string | null
  callback_on: string | null
  accepted_on: string | null
  started_on: string | null
}

const isDate = (d: unknown): d is string =>
  typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`))

/**
 * Check an outcome and produce the change to store. `today` is the clinic's
 * date. Returns the reason when it is not allowed. A step back may go to any
 * earlier stage but must say why; it never happens silently.
 */
export function applyOutcome(
  s: LeadState,
  m: Outcome,
  today: string,
): { patch: OutcomePatch } | { error: L } {
  if (!(m.to in RANK)) {
    return { error: { bg: 'Непознат резултат.', en: 'Unknown outcome.' } }
  }
  if (!AFTER_CONSULTATION.includes(s.stage)) {
    return {
      error: {
        bg: 'Първо отбележете, че консултацията е проведена.',
        en: 'Record that the consultation took place first.',
      },
    }
  }
  const backwards = RANK[m.to] < RANK[s.stage]
  if (m.to === s.stage && m.to !== 'decision_pending' && !m.correction) {
    return { error: { bg: 'Това вече е отбелязано.', en: 'This is already recorded.' } }
  }
  if (backwards && !m.correction) {
    return {
      error: {
        bg: 'Това връща запитването назад. Използвайте „Корекция“ и опишете какво е било грешно.',
        en: 'This moves the lead back. Use a correction and say what was wrong.',
      },
    }
  }
  if (m.correction && (m.note ?? '').trim().length < 3) {
    return {
      error: {
        bg: 'Опишете какво е било грешно в предишния запис.',
        en: 'Say what was wrong with the earlier entry.',
      },
    }
  }
  // A recorded sale is the pipeline saying "accepted". The follow-up row cannot
  // contradict it; the sale has to be removed where it was recorded.
  if (s.lead_status === 'won' && RANK[m.to] < RANK.treatment_accepted) {
    return {
      error: {
        bg: 'Има записана продажба за това запитване. Променете я в страницата на запитването.',
        en: 'A sale is recorded for this lead. Change it on the lead page.',
      },
    }
  }
  if (m.on != null && m.on !== '' && !isDate(m.on)) {
    return { error: { bg: 'Въведете дата във вида ГГГГ-ММ-ДД.', en: 'Use a date in the form YYYY-MM-DD.' } }
  }
  const on = m.on || today
  const patch: OutcomePatch = {
    post_stage: null,
    reason: null,
    callback_on: null,
    accepted_on: s.accepted_on,
    started_on: s.started_on,
  }

  if (m.to === 'consultation_attended' || m.to === 'treatment_proposed' || m.to === 'decision_pending') {
    // Reached forwards only from before acceptance; reached backwards only by a
    // correction. Either way nothing has been accepted or started any more.
    patch.accepted_on = null
    patch.started_on = null
  }
  if (m.to === 'treatment_proposed') patch.post_stage = 'treatment_proposed'
  if (m.to === 'decision_pending') {
    if (!isReason(m.reason)) {
      return {
        error: {
          bg: 'Изберете защо пациентът още не е решил. „Причината не е известна“ е валиден отговор.',
          en: 'Choose why the patient has not decided yet. “Unknown reason” is a valid answer.',
        },
      }
    }
    if (m.callback_on && !isDate(m.callback_on)) {
      return { error: { bg: 'Въведете дата във вида ГГГГ-ММ-ДД.', en: 'Use a date in the form YYYY-MM-DD.' } }
    }
    if (m.callback_on && m.callback_on < today) {
      return { error: { bg: 'Датата за контакт е в миналото.', en: 'The contact date is in the past.' } }
    }
    patch.post_stage = 'decision_pending'
    patch.reason = m.reason
    patch.callback_on = m.callback_on || null
  }
  if (m.to === 'treatment_accepted') {
    if (on > today) return { error: { bg: 'Тази дата е в бъдещето.', en: 'That date is in the future.' } }
    patch.accepted_on = on
    patch.started_on = null
  }
  if (m.to === 'treatment_started') {
    if (on > today) {
      return {
        error: {
          bg: 'Начало на лечение се отбелязва, след като се е случило, а не предварително.',
          en: 'A treatment start is recorded once it has happened, not in advance.',
        },
      }
    }
    patch.started_on = on
    patch.accepted_on = s.accepted_on ?? on
  }
  return { patch }
}

export const FU_TASK_KINDS = [
  { key: 'record_outcome', bg: 'Отбележете какво се случи на консултацията', en: 'Record what happened at the consultation' },
  { key: 'callback', bg: 'Обадете се на пациента', en: 'Call the patient back' },
  { key: 'reply', bg: 'Отговорете на съобщението на пациента', en: "Answer the patient's message" },
  { key: 'human_follow_up', bg: 'Личен разговор с пациента', en: 'Personal follow-up' },
  { key: 'readiness', bg: 'Уточнете готовността за започване', en: 'Check readiness to start' },
  { key: 'missing_data', bg: 'Допълнете липсващите данни', en: 'Complete missing details' },
  { key: 'review', bg: 'Прегледайте, преди да се изпрати нещо', en: 'Review before anything is sent' },
] as const
export type FuTaskKind = (typeof FU_TASK_KINDS)[number]['key']
export const taskLabel = (k: string, locale: Locale): string => {
  const kind = FU_TASK_KINDS.find((t) => t.key === k)
  return kind ? kind[locale] : k
}

/** What a message is for. Each purpose needs its own recorded permission; one does not imply another. */
export const FU_PURPOSES = [
  {
    key: 'service',
    label: { bg: 'Обслужване', en: 'Service' },
    text: {
      bg: 'Отговор на запитване на пациента или организиране на час, който той е поискал.',
      en: "Answering the patient's own enquiry or managing an appointment they asked for.",
    },
  },
  {
    key: 'follow_up',
    label: { bg: 'Проследяване', en: 'Follow-up' },
    text: {
      bg: 'По повод проведена консултация или направено предложение за лечение.',
      en: 'About a consultation or a treatment proposal that took place.',
    },
  },
  {
    key: 'marketing',
    label: { bg: 'Маркетинг', en: 'Marketing' },
    text: {
      bg: 'Рекламни или образователни съобщения. Изисква изрично съгласие.',
      en: 'Promotional or long-term educational messages. Needs explicit opt-in.',
    },
  },
] as const
export type FuPurpose = (typeof FU_PURPOSES)[number]['key']
export const isPurpose = (k: unknown): k is FuPurpose => FU_PURPOSES.some((p) => p.key === k)

/** The sections of the clinic's "today" screen, in the order a receptionist works through them. */
export const TODAY_SECTIONS = [
  {
    key: 'outcome',
    label: { bg: 'Чака резултат', en: 'Needs an outcome' },
    text: {
      bg: 'Часът за консултация е минал, а никой не е отбелязал какво се е случило.',
      en: 'The consultation time has passed and nobody recorded what happened.',
    },
  },
  {
    key: 'replies',
    label: { bg: 'Пациентът чака отговор', en: 'Unanswered messages' },
    text: { bg: 'Пациентът е писал и чака човек да му отговори.', en: 'The patient wrote and is waiting for a person.' },
  },
  {
    key: 'tasks',
    label: { bg: 'Задачи за днес', en: 'To do today' },
    text: { bg: 'Обаждания и проследявания с настъпил срок.', en: 'Callbacks and follow-ups that are due.' },
  },
  {
    key: 'pending',
    label: { bg: 'Обмислят', en: 'Decision pending' },
    text: { bg: 'Били са на консултация, още не са решили.', en: 'Attended, not decided yet.' },
  },
  {
    key: 'accepted',
    label: { bg: 'Приели, началото не е потвърдено', en: 'Accepted, start not confirmed' },
    text: {
      bg: 'Казали са „да“. Дали лечението е започнало, не е отбелязано.',
      en: 'Said yes. Whether treatment has begun is not recorded.',
    },
  },
  {
    key: 'started',
    label: { bg: 'Започнали лечение', en: 'Treatments started' },
    text: { bg: 'Потвърдени започвания през последните 30 дни.', en: 'Confirmed starts in the last 30 days.' },
  },
] as const
export type TodaySection = (typeof TODAY_SECTIONS)[number]['key']

export function todaySection(
  s: LeadState,
  o: { openTasksDue: boolean; nowIso: string; sinceDate: string },
): TodaySection | null {
  if (s.do_not_contact && !['treatment_accepted', 'treatment_started'].includes(s.stage)) return null
  if (needsOutcome(s, o.nowIso)) return 'outcome'
  if (s.awaiting_staff) return 'replies'
  if (o.openTasksDue) return 'tasks'
  if (s.stage === 'decision_pending' || s.stage === 'treatment_proposed') return 'pending'
  if (s.stage === 'treatment_accepted') return 'accepted'
  if (s.stage === 'treatment_started' && !!s.started_on && s.started_on >= o.sinceDate) return 'started'
  return null
}

export interface Counts {
  enquiries: number
  booked: number
  attended: number
  pending: number
  accepted: number
  started: number
  notProceeding: number
  /** Consultations whose outcome nobody recorded. Their own number, never folded into another. */
  unconfirmed: number
}

/**
 * How many leads stand where. Counts only: no rates, because a rate needs a
 * denominator and an unknown outcome belongs in neither half of one.
 * "Accepted" does not mean "not started" - it means the start is not confirmed.
 */
export function counts(rows: LeadState[], nowIso: string): Counts {
  const at = (...stages: string[]) => rows.filter((r) => stages.includes(r.stage)).length
  return {
    enquiries: rows.length,
    booked: at('consultation_booked'),
    attended: at('consultation_attended', 'treatment_proposed', 'decision_pending', 'treatment_accepted', 'treatment_started'),
    pending: at('treatment_proposed', 'decision_pending'),
    accepted: at('treatment_accepted'),
    started: at('treatment_started'),
    notProceeding: at('closed_not_proceeding'),
    unconfirmed: rows.filter((r) => needsOutcome(r, nowIso)).length,
  }
}

/** Today's date in a time zone, as YYYY-MM-DD. */
export function localDate(iso: string, timeZone: string): string {
  const parts: Record<string, string> = {}
  for (const p of new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso))) {
    if (p.type !== 'literal') parts[p.type] = p.value
  }
  return `${parts.year}-${parts.month}-${parts.day}`
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

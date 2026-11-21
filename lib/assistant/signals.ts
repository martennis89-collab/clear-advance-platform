/**
 * What the assistant may note about an enquiry, and nothing else.
 *
 * These are the qualification "questions" - except nobody is asked them. The
 * model reads what a visitor wrote and fills in a value only when the visitor
 * actually said it; everything else stays `unknown` and is not stored. A
 * visitor who writes "имам криви предни зъби, но не искам брекети" has already
 * answered two of them and is never asked either again.
 *
 * Deliberately NOT here:
 *  - a score. The clinic's page-side questionnaires carry one; this does not
 *    invent a second scale that would disagree with it.
 *  - anything clinical beyond the visitor's own one-word reason for asking.
 *    Suitability is decided in the chair, and health details a visitor mentions
 *    (gums, pain, medication) have no field to land in, on purpose.
 *
 * Every value is from a closed list, so a session row can never hold free text
 * and the lead record can never receive a sentence the model made up.
 */

export const SIGNAL_VALUES = {
  patient: ['adult', 'teen', 'child', 'unknown'],
  main_concern: ['crowding', 'spacing', 'bite', 'relapse', 'aesthetic', 'general_interest', 'unknown'],
  motivation: ['confidence', 'discretion', 'convenience', 'event', 'long_standing', 'exploring', 'unknown'],
  readiness: ['researching', 'comparing', 'wants_consultation', 'ready_to_start', 'unknown'],
  timeline: ['asap', 'few_months', 'later', 'undecided', 'unknown'],
  price_interest: ['yes', 'unknown'],
  financing_interest: ['yes', 'unknown'],
  location: ['in_city', 'outside_city', 'unknown'],
  can_attend: ['yes', 'no', 'unknown'],
  preferred_contact: ['phone', 'email', 'unknown'],
} as const

export type SignalKey = keyof typeof SIGNAL_VALUES
export type Signals = { [K in SignalKey]?: Exclude<(typeof SIGNAL_VALUES)[K][number], 'unknown'> }
export const SIGNAL_KEYS = Object.keys(SIGNAL_VALUES) as SignalKey[]

type Locale = 'bg' | 'en'

/**
 * What the person ringing the lead reads. Stored as text, like questionnaire
 * answers, because the console renders the value exactly as it arrives.
 */
const LABELS: Record<SignalKey, Record<string, Record<Locale, string>>> = {
  patient: {
    adult: { bg: 'Възрастен', en: 'Adult' },
    teen: { bg: 'Тийнейджър', en: 'Teenager' },
    child: { bg: 'Родител пита за дете', en: 'Parent asking for a child' },
  },
  main_concern: {
    crowding: { bg: 'Криви / струпани зъби', en: 'Crooked / crowded teeth' },
    spacing: { bg: 'Разстояния между зъбите', en: 'Gaps between teeth' },
    bite: { bg: 'Захапка', en: 'Bite' },
    relapse: { bg: 'Разместване след предишно лечение', en: 'Relapse after earlier treatment' },
    aesthetic: { bg: 'Естетика на усмивката', en: 'Smile aesthetics' },
    general_interest: { bg: 'Общ интерес към лечението', en: 'General interest' },
  },
  motivation: {
    confidence: { bg: 'Увереност при усмивка', en: 'Confidence when smiling' },
    discretion: { bg: 'Дискретно лечение', en: 'Discreet treatment' },
    convenience: { bg: 'Удобство', en: 'Convenience' },
    event: { bg: 'Предстоящо събитие', en: 'Upcoming event' },
    long_standing: { bg: 'Отдавна обмислян проблем', en: 'Long-standing concern' },
    exploring: { bg: 'Проучва възможностите', en: 'Exploring options' },
  },
  readiness: {
    researching: { bg: 'Проучва', en: 'Researching' },
    comparing: { bg: 'Сравнява варианти', en: 'Comparing options' },
    wants_consultation: { bg: 'Иска консултация', en: 'Wants a consultation' },
    ready_to_start: { bg: 'Готов(а) да започне скоро', en: 'Ready to start soon' },
  },
  timeline: {
    asap: { bg: 'Възможно най-скоро', en: 'As soon as practical' },
    few_months: { bg: 'В следващите месеци', en: 'Within a few months' },
    later: { bg: 'По-нататък', en: 'Later' },
    undecided: { bg: 'Не е решил(а)', en: 'Undecided' },
  },
  price_interest: { yes: { bg: 'Да', en: 'Yes' } },
  financing_interest: { yes: { bg: 'Да', en: 'Yes' } },
  location: {
    in_city: { bg: 'В града на клиниката', en: 'In the clinic’s city' },
    outside_city: { bg: 'Извън града на клиниката', en: 'Outside the clinic’s city' },
  },
  can_attend: {
    yes: { bg: 'Да', en: 'Yes' },
    no: { bg: 'Не', en: 'No' },
  },
  preferred_contact: {
    phone: { bg: 'Телефон', en: 'Phone' },
    email: { bg: 'Имейл', en: 'Email' },
  },
}

/** Keep only known keys holding known values. Anything else is dropped. */
export function sanitiseSignals(value: unknown): Signals {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, string> = {}
  for (const key of SIGNAL_KEYS) {
    const raw = (value as Record<string, unknown>)[key]
    if (typeof raw !== 'string' || raw === 'unknown') continue
    if ((SIGNAL_VALUES[key] as readonly string[]).includes(raw)) out[key] = raw
  }
  return out as Signals
}

/**
 * Later statements win; silence changes nothing. A turn where the visitor did
 * not mention their timeline must not erase the one they gave earlier.
 */
export function mergeSignals(known: Signals, next: unknown): Signals {
  return { ...known, ...sanitiseSignals(next) }
}

export function signalLabel(key: SignalKey, value: string, locale: Locale): string | null {
  return LABELS[key][value]?.[locale] ?? null
}

/**
 * The lead record's view of a conversation: the same flat `qualification` map a
 * questionnaire writes, with readable values. Unknown signals are simply
 * absent - "we did not ask" must never look like "they said no".
 */
export function signalsToQualification(signals: Signals, locale: Locale): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of SIGNAL_KEYS) {
    const value = signals[key]
    if (!value) continue
    const label = signalLabel(key, value, locale)
    if (label) out[key] = label
  }
  return out
}

/**
 * A summary that needs no model: used when the model call fails, so a lead is
 * never held up waiting for a nicer sentence.
 */
export function fallbackSummary(signals: Signals, serviceLabel: string, locale: Locale): string {
  const part = (key: SignalKey) => {
    const value = signals[key]
    return value ? signalLabel(key, value, locale) : null
  }
  if (locale === 'en') {
    const bits = [
      `Enquiry via the chat assistant about ${serviceLabel}.`,
      part('patient') && `Patient: ${part('patient')}.`,
      part('main_concern') && `Concern: ${part('main_concern')}.`,
      part('motivation') && `Motivation: ${part('motivation')}.`,
      part('timeline') && `Timeline: ${part('timeline')}.`,
      signals.financing_interest && 'Asked about instalments.',
    ]
    return bits.filter(Boolean).join(' ').slice(0, 300)
  }
  const bits = [
    `Запитване през чат асистента за ${serviceLabel}.`,
    part('patient') && `Пациент: ${part('patient')}.`,
    part('main_concern') && `Повод: ${part('main_concern')}.`,
    part('motivation') && `Мотивация: ${part('motivation')}.`,
    part('timeline') && `Срок: ${part('timeline')}.`,
    signals.financing_interest && 'Пита за разсрочено плащане.',
  ]
  return bits.filter(Boolean).join(' ').slice(0, 300)
}

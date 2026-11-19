/**
 * Checks that do not depend on the model behaving.
 *
 * A system prompt is a request. These are the parts of "never invent a price"
 * and "do not send contact details to an AI provider" that are enforced in
 * code, after and before the model respectively, so they hold on the day the
 * prompt is ignored or talked around.
 */

type Locale = 'bg' | 'en'

const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[A-Za-zА-Яа-я]{2,}/g
// Seven or more digits with the separators people type between them.
const PHONE = /(?:\+|00)?\d[\d\s().-]{5,}\d/g

/**
 * Remove phone numbers and email addresses before text leaves for the model.
 *
 * Contact details are collected by the form, which posts to our own lead
 * service. If a visitor types them into the chat anyway, the provider has no
 * use for them and must not receive them.
 */
export function redactContact(text: string): string {
  return text
    .replace(EMAIL, '[email]')
    .replace(PHONE, (match) => (match.replace(/\D/g, '').length >= 7 ? '[phone]' : match))
}

// "4000 €", "€ 4 000", "4,000 евро", "3500 лв", "EUR 4000", "4000 BGN", "€9"
// A number is either grouped in thousands or a plain run of digits, so two
// prices in one sentence are read as two prices and not as one long number.
const NUMBER = String.raw`(?:\d{1,3}(?:[ \u00a0.,]\d{3})+|\d+)(?:[.,]\d{1,2})?`
const CURRENCY = String.raw`(?:€|eur\b|евро|лв\.?|лева|bgn\b)`
const MONEY = new RegExp(`(?:${CURRENCY}\\s*(${NUMBER})|(${NUMBER})\\s*${CURRENCY})`, 'gi')

/** "4 000,50" -> "4000": whole units only, however they were punctuated. */
function wholeUnits(value: string): string {
  const grouped = /^\d{1,3}(?:[ \u00a0.,]\d{3})+/.exec(value)
  return (grouped ? grouped[0] : (/^\d+/.exec(value)?.[0] ?? '')).replace(/\D/g, '')
}

/** Every amount of money mentioned in a text, as whole-unit digit strings. */
export function moneyAmounts(text: string): string[] {
  return [...text.matchAll(MONEY)].map((match) => wholeUnits(match[1] ?? match[2] ?? '')).filter(Boolean)
}

const NO_PRICE: Record<Locale, string> = {
  bg: 'Нямам потвърдена информация за цена, която да Ви дам тук. Точната стойност зависи от индивидуалния план и се уточнява от клиниката след преглед. Ако желаете, мога да Ви помогна да заявите консултация.',
  en: 'I do not have confirmed pricing I can give you here. The exact cost depends on the individual plan and is confirmed by the clinic after an examination. If you like, I can help you request a consultation.',
}

export interface GuardedReply {
  reply: string
  /** True when the model's own text was replaced. */
  replaced: boolean
}

/**
 * The reply may only mention an amount of money that appears in the knowledge
 * it was given. One unlisted figure and the whole reply is replaced - a
 * half-corrected sentence about price is still a sentence about price.
 */
export function guardReply(reply: string, knowledgeText: string, locale: Locale): GuardedReply {
  const trimmed = reply.trim().slice(0, 1600)
  const known = new Set(moneyAmounts(knowledgeText))
  const invented = moneyAmounts(trimmed).some((amount) => !known.has(amount))
  if (invented) return { reply: NO_PRICE[locale], replaced: true }
  return { reply: trimmed, replaced: false }
}

export const FALLBACK_REPLY: Record<Locale, string> = {
  bg: 'В момента не мога да отговоря на този въпрос. Можете да заявите консултация и екипът на клиниката ще се свърже с Вас.',
  en: 'I cannot answer that right now. You can request a consultation and the clinic team will contact you.',
}

export const GAP_REPLY: Record<Locale, string> = {
  bg: 'Нямам потвърдена информация по този въпрос и не искам да Ви подведа. Екипът на клиниката може да Ви отговори точно - ако желаете, мога да Ви помогна да заявите консултация.',
  en: 'I do not have confirmed information on that and would rather not mislead you. The clinic team can answer precisely - if you like, I can help you request a consultation.',
}

export const URGENT_REPLY: Record<Locale, string> = {
  bg: 'Това, което описвате, е добре да бъде прегледано скоро от лекар по дентална медицина - не мога да го преценя в чат. При силна болка, оток, травма или висока температура потърсете спешна помощ (тел. 112).',
  en: 'What you describe should be seen by a dentist soon - I cannot assess it in a chat. For severe pain, swelling, injury or fever, seek emergency care (call 112).',
}

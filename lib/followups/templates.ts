/**
 * Message templates: a typed, whitelisted tag catalogue, validation, and a
 * renderer that cannot execute anything.
 *
 * A template body is plain text with three conveniences: a blank line starts a
 * paragraph, **text** is bold, and a line starting with "> " is a quiet note.
 * There is no HTML in a template and none can come in through a tag: every
 * value is escaped, and a link is only ever built from a tag whose value is an
 * https address the clinic configured.
 *
 * Pure, so the editor's live preview and the worker render with the same code.
 */
import type { FuPurpose, L } from './domain'

export interface TagDef {
  key: string
  label: L
  group: 'patient' | 'clinic' | 'sender' | 'appointment' | 'other'
  kind: 'text' | 'url' | 'date' | 'time'
  example: string
  /** What is used when the value is missing. `null` means there is no safe substitute: the message is not sent. */
  fallback: string | null
  /** Names a treatment, so it may not appear where a lock screen shows it. */
  sensitive?: boolean
  note?: L
}

export const TAG_GROUPS: Record<TagDef['group'], L> = {
  patient: { bg: 'Пациент', en: 'Patient' },
  clinic: { bg: 'Клиника', en: 'Clinic' },
  sender: { bg: 'Подател', en: 'Sender' },
  appointment: { bg: 'Час', en: 'Appointment' },
  other: { bg: 'Други', en: 'Other' },
}

export const TAGS: readonly TagDef[] = [
  { key: 'patient.first_name', group: 'patient', label: { bg: 'Име на пациента', en: "Patient's first name" }, kind: 'text', example: 'Мария', fallback: '', note: { bg: 'Когато името липсва, поздравът се изписва без него.', en: 'When the name is missing the greeting is written without it.' } },
  { key: 'clinic.name', group: 'clinic', label: { bg: 'Име на клиниката', en: 'Clinic name' }, kind: 'text', example: 'Дентален център Пример', fallback: null },
  { key: 'clinic.phone', group: 'clinic', label: { bg: 'Телефон на клиниката', en: 'Clinic telephone' }, kind: 'text', example: '+359 2 000 0000', fallback: null },
  { key: 'clinic.email', group: 'clinic', label: { bg: 'Имейл на клиниката', en: 'Clinic e-mail' }, kind: 'text', example: 'office@example.test', fallback: null },
  { key: 'clinic.address', group: 'clinic', label: { bg: 'Адрес на клиниката', en: 'Clinic address' }, kind: 'text', example: 'София, ул. Примерна 1', fallback: null },
  { key: 'clinic.website_url', group: 'clinic', label: { bg: 'Сайт на клиниката', en: 'Clinic website' }, kind: 'url', example: 'https://example.test', fallback: null },
  { key: 'clinic.booking_url', group: 'clinic', label: { bg: 'Връзка за онлайн записване', en: 'Online booking link' }, kind: 'url', example: 'https://example.test/booking', fallback: null },
  { key: 'sender.display_name', group: 'sender', label: { bg: 'Име на подателя', en: "Sender's name" }, kind: 'text', example: 'Екипът на Дентален център Пример', fallback: null },
  { key: 'appointment.date', group: 'appointment', label: { bg: 'Дата на часа', en: 'Appointment date' }, kind: 'date', example: '24 ноември 2026 г.', fallback: null, note: { bg: 'Никога не се измисля: без записан час съобщението не се изпраща.', en: 'Never invented: without a booked appointment the message is not sent.' } },
  { key: 'appointment.time', group: 'appointment', label: { bg: 'Час', en: 'Appointment time' }, kind: 'time', example: '14:30', fallback: null },
  { key: 'consultation.date', group: 'appointment', label: { bg: 'Дата на консултацията', en: 'Consultation date' }, kind: 'date', example: '18 ноември 2026 г.', fallback: null },
  { key: 'reschedule.url', group: 'appointment', label: { bg: 'Връзка за промяна на час', en: 'Rescheduling link' }, kind: 'url', example: 'https://example.test/reschedule', fallback: null },
  { key: 'service.display_name', group: 'other', label: { bg: 'Услуга', en: 'Service' }, kind: 'text', example: 'Invisalign', fallback: null, sensitive: true, note: { bg: 'Назовава лечение: не се допуска в темата на имейла.', en: 'Names a treatment: not allowed in the subject line.' } },
  { key: 'finance.options_url', group: 'other', label: { bg: 'Страница с начини на плащане', en: 'Payment options page' }, kind: 'url', example: 'https://example.test/payment-options', fallback: null, note: { bg: 'Само страница, одобрена от клиниката. Системата никога не изписва условия.', en: 'Only a page the clinic approved. No terms are ever written by the software.' } },
  { key: 'reply.email', group: 'other', label: { bg: 'Адрес за отговор', en: 'Reply address' }, kind: 'text', example: 'reply@example.test', fallback: null },
  { key: 'unsubscribe.url', group: 'other', label: { bg: 'Връзка за отписване', en: 'Unsubscribe link' }, kind: 'url', example: 'https://example.test/u/example', fallback: null, note: { bg: 'Задължителна във всяко маркетингово съобщение.', en: 'Required in every marketing message.' } },
]
export const tagDef = (k: string): TagDef | null => TAGS.find((t) => t.key === k) ?? null

const TAG = /\{\{\s*([^{}]*?)\s*\}\}/g
export const tagsIn = (s: string): string[] => [...s.matchAll(TAG)].map((m) => m[1])

export interface TemplateText {
  subject: string
  preview: string
  body: string
}

/** What must be fixed before a template can be published. */
export function templateErrors(t: TemplateText, purpose: FuPurpose | string): L[] {
  const out: L[] = []
  const all = `${t.subject}\n${t.preview}\n${t.body}`
  if (t.subject.trim().length < 3) out.push({ bg: 'Напишете тема.', en: 'Write the subject.' })
  if (t.subject.length > 150) out.push({ bg: 'Темата е по-дълга от 150 знака.', en: 'The subject is longer than 150 characters.' })
  if (t.body.trim().length < 20) out.push({ bg: 'Напишете съобщението.', en: 'Write the message.' })
  for (const k of new Set(tagsIn(all))) {
    if (!tagDef(k)) out.push({ bg: `„{{${k}}}“ не е поле. Изберете от списъка.`, en: `“{{${k}}}” is not a tag. Choose one from the list.` })
  }
  if (/\{\{|\}\}/.test(all.replace(TAG, ''))) {
    out.push({ bg: 'Едно поле не е затворено правилно. Използвайте списъка „Вмъкни поле“.', en: 'A tag is not closed properly. Use the “Insert tag” list.' })
  }
  for (const k of new Set(tagsIn(`${t.subject}\n${t.preview}`))) {
    if (tagDef(k)?.sensitive) out.push({ bg: `„{{${k}}}“ назовава лечение и не може да бъде в темата или в краткия текст.`, en: `“{{${k}}}” names a treatment and cannot be in the subject or the preview text.` })
  }
  if (/<\/?[a-z][^>]*>/i.test(all)) {
    out.push({ bg: 'В шаблона не се допуска HTML. Пишете обикновен текст; поддържат се **получер** и абзаци.', en: 'HTML is not allowed in a template. Use plain text; **bold** and paragraphs are supported.' })
  }
  if (/https?:\/\//i.test(all)) {
    out.push({ bg: 'Не изписвайте уеб адреси. Вмъкнете поле за връзка, което използва адрес, одобрен от клиниката.', en: 'Do not type web addresses. Insert a link tag, which uses an address the clinic has approved.' })
  }
  if (purpose === 'marketing' && !tagsIn(t.body).includes('unsubscribe.url')) {
    out.push({ bg: 'Маркетингово съобщение трябва да съдържа връзка за отписване: вмъкнете {{unsubscribe.url}}.', en: 'A marketing message must contain the unsubscribe link: insert {{unsubscribe.url}}.' })
  }
  return out
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
export const HTTPS = /^https:\/\/[^\s<>"']{4,300}$/
/** Punctuation left behind by an empty fallback ("Здравейте, ," becomes "Здравейте,"). */
const tidy = (s: string) => s.replace(/[ \t]+,/g, ',').replace(/,(\s*,)+/g, ',').replace(/[ \t]{2,}/g, ' ')

export interface RenderResult {
  subject: string
  preview: string
  html: string
  text: string
  missing: string[]
  used: string[]
}

/**
 * Render a template with the values of one contact. A tag with no value uses
 * its fallback when it has one; when it has none the tag is reported in
 * `missing` and the caller must not send. A link tag whose value is not an
 * https address counts as missing.
 */
export function renderTemplate(
  t: TemplateText,
  values: Record<string, string | null | undefined>,
  o: { brandColor?: string; footer?: string; testBanner?: string } = {},
): RenderResult {
  const missing = new Set<string>()
  const used = new Set<string>()
  const val = (k: string): string | null => {
    const d = tagDef(k)
    if (!d) {
      missing.add(k)
      return null
    }
    used.add(k)
    let v = (values[k] ?? '').toString().trim()
    if (d.kind === 'url' && v && !HTTPS.test(v)) v = ''
    if (v) return v
    if (d.fallback !== null) return d.fallback
    missing.add(k)
    return null
  }
  const plain = (s: string) => tidy(s.replace(TAG, (_, k: string) => val(k) ?? ''))
  const subject = plain(t.subject).replace(/\s+/g, ' ').trim()
  const preview = plain(t.preview).replace(/\s+/g, ' ').trim()
  const text = tidy(t.body.replace(/\r/g, '').replace(TAG, (_, k: string) => val(k) ?? ''))
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^> /gm, '')

  const color = /^#[0-9a-f]{6}$/i.test(o.brandColor ?? '') ? o.brandColor! : '#14524a'
  // Escape the author's text first, then put escaped values in; a link tag
  // becomes an anchor on its own address and nothing else ever becomes markup.
  const inline = (line: string) =>
    esc(line)
      .replace(TAG, (_, k: string) => {
        const v = val(k)
        if (v == null) return ''
        return tagDef(k)?.kind === 'url' ? `<a href="${esc(v)}" style="color:${color}">${esc(v)}</a>` : esc(v)
      })
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  const paragraphs = t.body
    .replace(/\r/g, '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const lines = p.split('\n')
      const quiet = lines.every((l) => l.startsWith('> '))
      const html = lines.map((l) => tidy(inline(quiet ? l.slice(2) : l))).join('<br>')
      return quiet
        ? `<p style="margin:0 0 14px;color:#6b6d68;font-size:13px;line-height:1.5">${html}</p>`
        : `<p style="margin:0 0 14px;line-height:1.55">${html}</p>`
    })
    .join('')
  const banner = o.testBanner
    ? `<div style="max-width:560px;margin:0 auto 10px;padding:8px 12px;background:#fff4d6;border:1px solid #e0b100;border-radius:8px;font-size:13px;font-weight:700;color:#7a5b00">${esc(o.testBanner)}</div>`
    : ''
  const footer = o.footer
    ? `<div style="max-width:560px;margin:10px auto 0;padding:0 24px;color:#6b6d68;font-size:12px;line-height:1.5">${esc(o.footer)}</div>`
    : ''
  const html =
    `<div style="background:#fbfbfa;padding:24px 12px;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1b1c1a;font-size:15px">` +
    banner +
    `<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;border-top:4px solid ${color};padding:26px 24px">${paragraphs}</div>` +
    footer +
    `</div>`
  return { subject, preview, html, text, missing: [...missing], used: [...used] }
}

export const SAMPLE_VALUES: Record<string, string> = Object.fromEntries(TAGS.map((t) => [t.key, t.example]))

/** A stable fingerprint of what was rendered, stored with the message. */
export function renderHash(r: { subject: string; text: string }): string {
  let h = 2166136261
  for (const ch of `${r.subject}\n${r.text}`) {
    h ^= ch.codePointAt(0)!
    h = Math.imul(h, 16777619) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

export interface MasterTemplate {
  key: string
  name: L
  purpose: FuPurpose
  subject: string
  preview: string
  body: string
}

/**
 * Bump when a master text below changes. A clinic's copy records the version
 * it started from, so the editor can say "a newer master exists" - it is never
 * applied for them.
 */
export const MASTER_VERSION = 1

const SIGN = 'Поздрави,\n{{sender.display_name}}\n{{clinic.name}}\n{{clinic.phone}}'

/**
 * The master library, in Bulgarian. Short, plain, written for a real patient:
 * no pressure, no promised results, no financing terms, no medical advice.
 * Every clinic gets its own copy to edit and must approve it before anything
 * can be sent.
 *
 * The wording is a first draft: it has not been reviewed by a native-speaking
 * clinician or by a lawyer. See FOLLOWUPS.md.
 */
export const MASTER_TEMPLATES: readonly MasterTemplate[] = [
  {
    key: 'enquiry_received', name: { bg: 'Получено запитване', en: 'Enquiry received' }, purpose: 'service',
    subject: 'Получихме Вашето запитване — {{clinic.name}}', preview: 'Благодарим Ви, че се свързахте с нас.',
    body: `Здравейте, {{patient.first_name}},\n\nБлагодарим Ви, че се свързахте с {{clinic.name}}. Получихме Вашето запитване и член на екипа ни ще се свърже с Вас.\n\nАко предпочитате да ни потърсите Вие, можете да отговорите на този имейл или да се обадите на {{clinic.phone}}.\n\n${SIGN}`,
  },
  {
    key: 'appointment_confirmation', name: { bg: 'Потвърждение на час', en: 'Appointment confirmation' }, purpose: 'service',
    subject: 'Потвърждение на час — {{clinic.name}}', preview: 'Вашият час е записан.',
    body: `Здравейте, {{patient.first_name}},\n\nВашият час в {{clinic.name}} е записан за **{{appointment.date}} в {{appointment.time}}**.\n\nАдрес: {{clinic.address}}\n\nАко се налага да промените часа, моля, обадете ни се на {{clinic.phone}} или отговорете на този имейл.\n\n${SIGN}`,
  },
  {
    key: 'appointment_reminder', name: { bg: 'Напомняне за час', en: 'Appointment reminder' }, purpose: 'service',
    subject: 'Напомняне за Вашия час — {{clinic.name}}', preview: 'Очакваме Ви.',
    body: `Здравейте, {{patient.first_name}},\n\nНапомняме Ви за часа Ви в {{clinic.name}} на **{{appointment.date}} в {{appointment.time}}**.\n\nАко не можете да дойдете, моля, уведомете ни на {{clinic.phone}}, за да Ви предложим друг час.\n\n${SIGN}`,
  },
  {
    key: 'no_show_rebooking', name: { bg: 'Нов час след неявяване', en: 'No-show rebooking' }, purpose: 'service',
    subject: 'Да Ви запишем нов час? — {{clinic.name}}', preview: 'Разминахме се — с удоволствие ще намерим друг час.',
    body: `Здравейте, {{patient.first_name}},\n\nНе успяхме да се видим на записания час. Разбираме, че плановете се променят.\n\nАко желаете, ще Ви запишем нов час в удобно за Вас време — просто отговорете на този имейл или ни се обадете на {{clinic.phone}}.\n\n${SIGN}`,
  },
  {
    key: 'post_consultation_checkin', name: { bg: 'След консултацията', en: 'Post-consultation check-in' }, purpose: 'follow_up',
    subject: 'Благодарим Ви, че посетихте {{clinic.name}}', preview: 'Ако имате въпроси, екипът ни е насреща.',
    body: `Здравейте, {{patient.first_name}},\n\nБлагодарим Ви, че посетихте {{clinic.name}}.\n\nИскахме да проверим дали имате допълнителни въпроси след разговора ни. Ако има нещо, което бихте искали да уточним, можете просто да отговорите на този имейл.\n\n${SIGN}`,
  },
  {
    key: 'pending_finance', name: { bg: 'Въпроси за плащането', en: 'Financing concern' }, purpose: 'follow_up',
    subject: 'Възможности за плащане — {{clinic.name}}', preview: 'Можем да обсъдим вариантите заедно.',
    body: `Здравейте, {{patient.first_name}},\n\nСлед консултацията споменахте, че бихте искали да помислите за финансовата страна на лечението.\n\nИнформация за начините на плащане в {{clinic.name}} можете да намерите тук: {{finance.options_url}}\n\nАко предпочитате, ще ги обсъдим по телефона — обадете ни се на {{clinic.phone}} или отговорете на този имейл.\n\n${SIGN}`,
  },
  {
    key: 'pending_questions', name: { bg: 'Въпроси без отговор', en: 'Unanswered questions' }, purpose: 'follow_up',
    subject: 'Имате ли въпроси? — {{clinic.name}}', preview: 'С удоволствие ще отговорим.',
    body: `Здравейте, {{patient.first_name}},\n\nАко след консултацията са останали въпроси без отговор, ще се радваме да ги обсъдим с Вас. Можем да уговорим кратък разговор с член на екипа ни.\n\nОтговорете на този имейл или ни се обадете на {{clinic.phone}}.\n\n${SIGN}`,
  },
  {
    key: 'pending_timing', name: { bg: 'Когато моментът е подходящ', en: 'Timing concern' }, purpose: 'follow_up',
    subject: 'Когато Ви е удобно — {{clinic.name}}', preview: 'Няма нужда да бързате.',
    body: `Здравейте, {{patient.first_name}},\n\nРазбираме, че моментът за започване на лечение трябва да е подходящ за Вас.\n\nАко желаете да се свържем с Вас по-късно, отговорете на този имейл с удобен за Вас период и ще го отбележим.\n\n${SIGN}`,
  },
  {
    key: 'pending_general', name: { bg: 'Обща проверка', en: 'Decision-pending check-in' }, purpose: 'follow_up',
    subject: 'Как можем да помогнем? — {{clinic.name}}', preview: 'Насреща сме, ако имате нужда от нещо.',
    body: `Здравейте, {{patient.first_name}},\n\nПишем Ви, за да проверим дали можем да Ви бъдем полезни с допълнителна информация след посещението Ви в {{clinic.name}}.\n\nАко имате въпроси, отговорете на този имейл или ни се обадете на {{clinic.phone}}.\n\n${SIGN}`,
  },
  {
    key: 'final_checkin', name: { bg: 'Последно съобщение', en: 'Final check-in' }, purpose: 'follow_up',
    subject: 'Последно съобщение от {{clinic.name}}', preview: 'Няма да Ви безпокоим повече.',
    body: `Здравейте, {{patient.first_name}},\n\nТова е последното ни съобщение по повод Вашата консултация. Не искаме да Ви безпокоим излишно.\n\nАко в бъдеще решите да продължим разговора, ще се радваме да Ви чуем на {{clinic.phone}}.\n\n${SIGN}`,
  },
  {
    key: 'later_contact', name: { bg: 'Уговорен по-късен контакт', en: 'Contact requested later' }, purpose: 'follow_up',
    subject: 'Свързваме се, както се уговорихме — {{clinic.name}}', preview: 'Помолихте ни да Ви потърсим по-късно.',
    body: `Здравейте, {{patient.first_name}},\n\nПри последния ни разговор ни помолихте да се свържем с Вас по-късно. Пишем Ви, за да попитаме дали сега е удобен момент.\n\nМожете да отговорите на този имейл или да ни се обадите на {{clinic.phone}}.\n\n${SIGN}`,
  },
  {
    key: 'treatment_start_confirmation', name: { bg: 'Начало на лечението', en: 'Treatment start confirmation' }, purpose: 'service',
    subject: 'Добре дошли — {{clinic.name}}', preview: 'Радваме се, че започваме заедно.',
    body: `Здравейте, {{patient.first_name}},\n\nРадваме се, че започваме заедно. Ако имате въпроси преди следващото посещение, обадете ни се на {{clinic.phone}} или отговорете на този имейл.\n\n${SIGN}`,
  },
  {
    key: 'nurture_education', name: { bg: 'Полезна информация (маркетинг)', en: 'Educational note (marketing)' }, purpose: 'marketing',
    subject: 'Полезна информация от {{clinic.name}}', preview: 'Изпращаме Ви я, защото се абонирахте.',
    body: `Здравейте, {{patient.first_name}},\n\nИзпращаме Ви тази информация, защото сте се абонирали за новини от {{clinic.name}}.\n\nПовече можете да прочетете на нашия сайт: {{clinic.website_url}}\n\n${SIGN}\n\n> Ако не желаете да получавате такива съобщения, можете да се отпишете тук: {{unsubscribe.url}}`,
  },
]

const SIGN_EN = 'Kind regards,\n{{sender.display_name}}\n{{clinic.name}}\n{{clinic.phone}}'

/**
 * The same library in English, for a clinic whose language is English. Same
 * keys, same tags, same rules: no pressure, no promised results, no financing
 * terms, no medical advice.
 *
 * Like the Bulgarian wording it is a first draft that no clinician or lawyer
 * has reviewed, and a clinic must approve its own copy before anything is sent.
 */
export const MASTER_TEXT_EN: Readonly<Record<string, TemplateText>> = {
  enquiry_received: {
    subject: 'We have received your enquiry — {{clinic.name}}', preview: 'Thank you for getting in touch.',
    body: `Hello {{patient.first_name}},\n\nThank you for getting in touch with {{clinic.name}}. We have received your enquiry and a member of our team will contact you.\n\nIf you would rather contact us yourself, you can reply to this e-mail or call us on {{clinic.phone}}.\n\n${SIGN_EN}`,
  },
  appointment_confirmation: {
    subject: 'Your appointment is confirmed — {{clinic.name}}', preview: 'Your appointment is booked.',
    body: `Hello {{patient.first_name}},\n\nYour appointment at {{clinic.name}} is booked for **{{appointment.date}} at {{appointment.time}}**.\n\nAddress: {{clinic.address}}\n\nIf you need to change the appointment, please call us on {{clinic.phone}} or reply to this e-mail.\n\n${SIGN_EN}`,
  },
  appointment_reminder: {
    subject: 'A reminder of your appointment — {{clinic.name}}', preview: 'We look forward to seeing you.',
    body: `Hello {{patient.first_name}},\n\nThis is a reminder of your appointment at {{clinic.name}} on **{{appointment.date}} at {{appointment.time}}**.\n\nIf you are unable to come, please let us know on {{clinic.phone}} so that we can offer you another time.\n\n${SIGN_EN}`,
  },
  no_show_rebooking: {
    subject: 'Shall we find you another time? — {{clinic.name}}', preview: 'We missed you — we would be glad to find another time.',
    body: `Hello {{patient.first_name}},\n\nWe did not manage to see you at your appointment. We understand that plans change.\n\nIf you would like, we will book another appointment at a time that suits you — simply reply to this e-mail or call us on {{clinic.phone}}.\n\n${SIGN_EN}`,
  },
  post_consultation_checkin: {
    subject: 'Thank you for visiting {{clinic.name}}', preview: 'If you have any questions, our team is here.',
    body: `Hello {{patient.first_name}},\n\nThank you for visiting {{clinic.name}}.\n\nWe wanted to check whether you have any further questions after our conversation. If there is anything you would like us to clarify, you can simply reply to this e-mail.\n\n${SIGN_EN}`,
  },
  pending_finance: {
    subject: 'Payment options — {{clinic.name}}', preview: 'We can go through the options together.',
    body: `Hello {{patient.first_name}},\n\nAfter your consultation you mentioned that you would like to think about the financial side of the treatment.\n\nYou can find information about the ways to pay at {{clinic.name}} here: {{finance.options_url}}\n\nIf you prefer, we can go through them by telephone — call us on {{clinic.phone}} or reply to this e-mail.\n\n${SIGN_EN}`,
  },
  pending_questions: {
    subject: 'Do you have any questions? — {{clinic.name}}', preview: 'We would be glad to answer them.',
    body: `Hello {{patient.first_name}},\n\nIf any questions were left unanswered after your consultation, we would be glad to go through them with you. We can arrange a short conversation with a member of our team.\n\nReply to this e-mail or call us on {{clinic.phone}}.\n\n${SIGN_EN}`,
  },
  pending_timing: {
    subject: 'Whenever suits you — {{clinic.name}}', preview: 'There is no need to hurry.',
    body: `Hello {{patient.first_name}},\n\nWe understand that the time to begin treatment has to be right for you.\n\nIf you would like us to contact you later, reply to this e-mail with a period that suits you and we will make a note of it.\n\n${SIGN_EN}`,
  },
  pending_general: {
    subject: 'How can we help? — {{clinic.name}}', preview: 'We are here if you need anything.',
    body: `Hello {{patient.first_name}},\n\nWe are writing to check whether any further information would be useful to you after your visit to {{clinic.name}}.\n\nIf you have questions, reply to this e-mail or call us on {{clinic.phone}}.\n\n${SIGN_EN}`,
  },
  final_checkin: {
    subject: 'A last message from {{clinic.name}}', preview: 'We will not trouble you again.',
    body: `Hello {{patient.first_name}},\n\nThis is our last message about your consultation. We do not want to trouble you unnecessarily.\n\nIf you decide in future to continue the conversation, we would be glad to hear from you on {{clinic.phone}}.\n\n${SIGN_EN}`,
  },
  later_contact: {
    subject: 'Getting in touch, as agreed — {{clinic.name}}', preview: 'You asked us to contact you later.',
    body: `Hello {{patient.first_name}},\n\nWhen we last spoke, you asked us to contact you later. We are writing to ask whether now is a convenient time.\n\nYou can reply to this e-mail or call us on {{clinic.phone}}.\n\n${SIGN_EN}`,
  },
  treatment_start_confirmation: {
    subject: 'Welcome — {{clinic.name}}', preview: 'We are glad to be starting together.',
    body: `Hello {{patient.first_name}},\n\nWe are glad to be starting together. If you have any questions before your next visit, call us on {{clinic.phone}} or reply to this e-mail.\n\n${SIGN_EN}`,
  },
  nurture_education: {
    subject: 'Useful information from {{clinic.name}}', preview: 'We are sending it because you subscribed.',
    body: `Hello {{patient.first_name}},\n\nWe are sending you this information because you subscribed to news from {{clinic.name}}.\n\nYou can read more on our website: {{clinic.website_url}}\n\n${SIGN_EN}\n\n> If you do not wish to receive messages like this, you can unsubscribe here: {{unsubscribe.url}}`,
  },
}

/** The master wording of one entry in a clinic's language. Bulgarian unless the clinic is English. */
export function masterText(master: MasterTemplate, locale: string): TemplateText {
  const english = locale === 'en' ? MASTER_TEXT_EN[master.key] : undefined
  return english ?? { subject: master.subject, preview: master.preview, body: master.body }
}

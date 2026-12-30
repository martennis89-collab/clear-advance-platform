import { escapeHtml } from '@/lib/notify'
import type { Lead, Organization } from '@/lib/types'

/**
 * "Confirmed lead - call to book", sent to the clinic once.
 *
 * Where an agency rings new leads first, the clinic's reception should not be
 * disturbed by every enquiry, only by the ones a person has spoken to and who
 * said they want an appointment. Moving a lead to Qualified is that statement.
 *
 * This is the one automation unlocked beyond the new-lead email (CLAUDE.md).
 * It is not a framework: a fixed stage, a fixed recipient column, a fixed email.
 * Same contract as notifyNewLead - unconfigured or failed is logged and swallowed,
 * and must never stand in the way of the stage change that triggered it.
 */

const RESEND_ENDPOINT = 'https://api.resend.com/emails'

export type OrgForAlert = Pick<Organization, 'id' | 'slug' | 'name' | 'booking_alert_email' | 'locale'>
export type LeadForAlert = Pick<Lead, 'id' | 'name' | 'phone_e164' | 'email' | 'qualification'>

export interface BookingAlertMail {
  subject: string
  html: string
  text: string
}

const humanise = (key: string) => key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())

// The lead page humanises keys ("quiz_result" -> "Quiz result") because Clear Advance only
// accepts ASCII keys. A Bulgarian-speaking clinic reading an email should not see
// English labels, so the ones the Anton Petev landing page sends are translated here.
const BG_LABELS: Record<string, string> = {
  city: 'Град',
  funnel: 'Откъде идва запитването',
  audience: 'За кого',
  form_page: 'Страница на формата',
  quiz_result: 'Резултат от теста',
  quiz_points: 'Точки от теста',
}

function answerLabel(key: string, en: boolean): string {
  const question = /^question_(\d+)$/.exec(key)
  if (question) return en ? `Question ${question[1]}` : `Въпрос ${question[1]}`
  if (!en && BG_LABELS[key]) return BG_LABELS[key]
  return humanise(key)
}

export function buildBookingAlert(args: {
  organization: Pick<Organization, 'slug' | 'name' | 'locale'>
  lead: LeadForAlert
  note: string | null
  baseUrl: string
}): BookingAlertMail {
  const { organization, lead, note, baseUrl } = args
  const en = organization.locale === 'en'
  const t = (bg: string, english: string) => (en ? english : bg)
  const link = `${baseUrl.replace(/\/$/, '')}/o/${organization.slug}/leads/${lead.id}`

  const rows: Array<[string, string]> = [
    [t('Име', 'Name'), lead.name],
    [t('Телефон', 'Phone'), lead.phone_e164],
    [t('Имейл', 'Email'), lead.email ?? '—'],
  ]

  // Same exclusions as the new-lead email: quiz_score routes priority and a bare
  // number beside a patient's name invites being read as a judgement of them.
  const answers: Array<[string, string]> = Object.entries(
    (lead.qualification ?? {}) as Record<string, string>,
  )
    .filter(([key]) => key !== 'quiz_score' && key !== 'quiz_source')
    .map(([key, value]): [string, string] => [answerLabel(key, en), value])

  const heading = t('Потвърден лийд — готов да запази час', 'Confirmed lead — ready to book')
  const intro = t(
    'Нашият екип се свърза с този пациент по телефона и потвърди, че иска да запази час. Моля, обадете се възможно най-скоро, за да уговорите час.',
    'Our team has spoken to this patient by phone and confirmed they want to book an appointment. Please call them as soon as possible to arrange it.',
  )
  const noteHeading = t('Бележка от обаждането', 'Note from the call')
  const answersHeading = t('Отговори от формата', 'Form answers')
  const openLabel = t('Отворете запитването', 'Open enquiry')
  const next = t(
    'След като часът е уговорен, отбележете „Записан час“ в Clear Advance.',
    'Once the appointment is arranged, mark the lead “Booked” in Clear Advance.',
  )

  // One "Label: value" line per field, with a literal colon and space between them.
  // A table with padding-based gaps depends on the reader's mail client honouring
  // that padding; when one does not, label and value run together ("ИмеMartin").
  // Plain text separated by real characters reads correctly everywhere.
  const e = escapeHtml
  const lines = (items: Array<[string, string]>) =>
    items
      .map(([k, v]) => `<span style="color:#6b6d68">${e(k)}:</span> <strong>${e(v)}</strong>`)
      .join('<br>')

  const font = "font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1b1c1a"
  const html =
    `<div lang="${en ? 'en' : 'bg'}" style="${font};max-width:560px">` +
    `<p style="font-size:17px;font-weight:bold;margin:0 0 10px">${e(heading)}</p>` +
    `<p style="margin:0 0 14px">${e(intro)}</p>` +
    `<p style="margin:0">${lines(rows)}</p>` +
    (note
      ? `<p style="margin:16px 0 4px;font-weight:bold">${e(noteHeading)}</p>` +
        `<p style="margin:0;white-space:pre-wrap">${e(note)}</p>`
      : '') +
    (answers.length
      ? `<p style="margin:16px 0 4px;font-weight:bold">${e(answersHeading)}</p>` +
        `<p style="margin:0">${lines(answers)}</p>`
      : '') +
    `<p style="margin:16px 0 0"><a href="${e(link)}">${e(openLabel)}</a></p>` +
    `<p style="margin:12px 0 0;color:#6b6d68;font-size:13px">${e(next)}</p>` +
    `</div>`

  const text = [
    heading,
    '',
    intro,
    '',
    ...rows.map(([k, v]) => `${k}: ${v}`),
    ...(note ? ['', `${noteHeading}:`, note] : []),
    ...(answers.length ? ['', `${answersHeading}:`, ...answers.map(([k, v]) => `${k}: ${v}`)] : []),
    '',
    `${openLabel}: ${link}`,
    '',
    next,
  ].join('\n')

  return {
    subject: `${t('Потвърден лийд — обадете се за час', 'Confirmed lead — call to book')}: ${lead.name.replace(/[\r\n]+/g, ' ')}`,
    html,
    text,
  }
}

export type SendResult = 'sent' | 'skipped' | 'failed'
/** A send that went out, with what is needed to follow it: the provider's message id and where it went. */
export interface SentAlert { result: 'sent'; email_id: string | null; to: string }
export type SendOutcome = SendResult | SentAlert

export async function sendBookingAlert(args: {
  organization: OrgForAlert
  lead: LeadForAlert
  note: string | null
}): Promise<SendOutcome> {
  const apiKey = process.env.RESEND_API_KEY
  const from = process.env.NOTIFICATION_FROM_EMAIL
  const to = args.organization.booking_alert_email

  if (!apiKey || !from) {
    console.warn('[booking-alert] email not configured - skipping')
    return 'skipped'
  }
  if (!to) return 'skipped'

  const mail = buildBookingAlert({
    organization: args.organization,
    lead: args.lead,
    note: args.note,
    baseUrl: process.env.APP_BASE_URL ?? '',
  })

  try {
    const res = await fetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], ...mail }),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      console.error('[booking-alert] Resend responded', res.status, { organization: args.organization.slug })
      return 'failed'
    }
    // The id is what a delivery report is matched on. A send without one still
    // counts as sent: the clinic was mailed, we just cannot follow the message.
    let emailId: string | null = null
    try {
      const body = (await res.json()) as { id?: unknown }
      if (typeof body?.id === 'string' && body.id) emailId = body.id
    } catch {
      /* no body: sent, not followable */
    }
    return { result: 'sent', email_id: emailId, to }
  } catch (err) {
    console.error('[booking-alert] request failed', { organization: args.organization.slug }, err)
    return 'failed'
  }
}

/**
 * The storage the alert needs, narrowed so the decision logic below can be tested
 * without a database. `claim` is the atomic "first one wins": it only succeeds
 * while the lead is still Qualified and has never been alerted, so two saves in
 * quick succession cannot both send.
 */
export interface AlertStore {
  claim(leadId: string, organizationId: string): Promise<LeadForAlert | null>
  release(leadId: string, organizationId: string): Promise<void>
  /** Remember which message was sent and where, so its delivery can be shown. Optional: an alert works without it. */
  record?(leadId: string, organizationId: string, sent: { email_id: string | null; to: string }): Promise<void>
}

export async function alertClinicIfReady(args: {
  store: AlertStore
  organization: OrgForAlert
  leadId: string
  note: string | null
  send?: (args: { organization: OrgForAlert; lead: LeadForAlert; note: string | null }) => Promise<SendOutcome>
}): Promise<'sent' | 'no_recipient' | 'already_alerted' | 'failed'> {
  const { store, organization, leadId, note, send = sendBookingAlert } = args

  // Nothing to claim: leave the lead unmarked so that setting an address later
  // and saving the stage again still alerts.
  if (!organization.booking_alert_email) return 'no_recipient'

  const lead = await store.claim(leadId, organization.id)
  if (!lead) return 'already_alerted'

  const outcome = await send({ organization, lead, note })
  const result = typeof outcome === 'string' ? outcome : outcome.result
  if (result === 'sent') {
    // Recording is for the status display only: a problem here must not turn a
    // delivered alert into a retry that mails the clinic twice.
    if (store.record) {
      try {
        await store.record(leadId, organization.id, typeof outcome === 'string' ? { email_id: null, to: organization.booking_alert_email } : { email_id: outcome.email_id, to: outcome.to })
      } catch (err) {
        console.error('[booking-alert] delivery record not saved', { lead: leadId }, err instanceof Error ? err.message : err)
      }
    }
    return 'sent'
  }

  // Not delivered, so the clinic does not know. Hand the claim back so that
  // saving the stage again retries instead of the lead being silently lost.
  await store.release(leadId, organization.id)
  return 'failed'
}

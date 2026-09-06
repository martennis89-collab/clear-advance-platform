import type { Lead, Organization } from '@/lib/types'
import { escapeHtml } from '@/lib/notify'

/**
 * "We've received your enquiry", to the person who made it.
 *
 * The clinic already gets an alert. The patient got nothing, which is the wrong
 * way round: they are the one waiting, and silence in the minutes after a form
 * submission is when someone fills in a competitor's form as well.
 *
 * Three rules shape what this is allowed to be.
 *
 * It is transactional, not marketing. Someone who has just asked to be
 * contacted is expecting exactly this, so it is not gated on marketing consent
 * -- but it must therefore stay a confirmation and never carry an offer.
 *
 * It comes from the clinic. Their domain, their name, their reply address. A
 * patient did not give their details to us.
 *
 * Unconfigured is a valid state, as everywhere else in this codebase: no
 * sending identity, no email address, or no API key all mean log and return.
 * A confirmation nobody sent must never take down lead capture.
 */

const RESEND_ENDPOINT = 'https://api.resend.com/emails'

export async function sendLeadConfirmation(args: {
  organization: Pick<
    Organization,
    'slug' | 'name' | 'locale' | 'patient_email_from' | 'patient_email_reply_to'
  >
  lead: Pick<Lead, 'name' | 'email' | 'phone_e164'>
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY
  const from = args.organization.patient_email_from

  if (!apiKey) return
  if (!from) {
    // Deliberately quiet. A client without a verified sending domain is a normal
    // state, not a fault, and it must not fill the log on every lead.
    return
  }
  if (!args.lead.email) return

  const en = args.organization.locale === 'en'
  const t = (bg: string, english: string) => (en ? english : bg)

  // Only the given name. "Здравейте, Мария Иванова Петрова" reads like a summons.
  const firstName = args.lead.name.trim().split(/\s+/)[0] ?? ''
  const clinic = escapeHtml(args.organization.name)

  const html =
    `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.55;color:#1b1c1a">` +
    `<p>${t('Здравейте', 'Hello')}, ${escapeHtml(firstName)},</p>` +
    `<p>${t(
      `Благодарим Ви — получихме Вашето запитване до ${clinic}.`,
      `Thank you — we have received your enquiry to ${clinic}.`,
    )}</p>` +
    `<p>${t(
      `Ще Ви потърсим на ${escapeHtml(args.lead.phone_e164)} в рамките на един работен ден.`,
      `We will call you on ${escapeHtml(args.lead.phone_e164)} within one working day.`,
    )}</p>` +
    `<p>${t(
      'Ако междувременно имате въпрос, можете просто да отговорите на този имейл.',
      'If you have a question in the meantime, simply reply to this email.',
    )}</p>` +
    `<p style="margin-top:20px">${clinic}</p>` +
    `</div>`

  try {
    const res = await fetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [args.lead.email],
        ...(args.organization.patient_email_reply_to
          ? { reply_to: args.organization.patient_email_reply_to }
          : {}),
        subject: t('Получихме Вашето запитване', 'We have received your enquiry'),
        html,
      }),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      console.error('[patient-email] Resend responded', res.status, {
        organization: args.organization.slug,
      })
    }
  } catch (err) {
    // The tenant and the failure, never the patient's address.
    console.error('[patient-email] request failed', { organization: args.organization.slug }, err)
  }
}

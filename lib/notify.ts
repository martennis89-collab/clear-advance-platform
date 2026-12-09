import type { Lead, Organization } from '@/lib/types'

/**
 * "You have a new lead" email to the clinic.
 *
 * This is the first item of V0.3 for a reason: when HighLevel came out, nothing
 * alerted the clinic any more. A lead nobody rings within the hour is a lead
 * that never becomes an attended appointment - and an attended appointment is
 * the signal the whole platform exists to send back to Meta and Google.
 *
 * Unconfigured is a valid state: it logs and returns, exactly like the landing
 * page's Meta CAPI call. A tracking or notification problem must never take
 * down lead capture.
 */

const RESEND_ENDPOINT = 'https://api.resend.com/emails'

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export async function notifyNewLead(args: {
  organization: Pick<Organization, 'slug' | 'name' | 'notification_email' | 'timezone' | 'locale'>
  lead: Pick<Lead, 'id' | 'name' | 'phone_e164' | 'email' | 'utm_source' | 'utm_campaign' | 'utm_content' | 'qualification'>
}): Promise<void> {
  /*
   * The platform's own sender, and deliberately its own credential.
   *
   * A Resend key authorises only the domains inside its own account, and the
   * two senders here point at different ones: the clinic's confirmation to the
   * patient goes from the clinic's domain, while this alert goes from ours.
   * Holding both in one account means one domain slot per client plus one for
   * us, which the plan does not stretch to - so `clearadvance.eu` lives apart
   * from the client domains and needs the key that owns it.
   *
   * Falls back to the single key, so a one-account setup still works with
   * nothing extra set, and `||` rather than `??` so an empty variable falls
   * through instead of authorising nothing.
   */
  const apiKey = process.env.NOTIFICATION_RESEND_API_KEY || process.env.RESEND_API_KEY
  const from = process.env.NOTIFICATION_FROM_EMAIL
  const to = args.organization.notification_email

  if (!apiKey || !from) {
    console.warn('[notify] email not configured - skipping new-lead notification')
    return
  }
  if (!to) {
    console.warn('[notify] no notification_email set', { organization: args.organization.slug })
    return
  }

  const base = process.env.APP_BASE_URL?.replace(/\/$/, '') ?? ''
  const link = `${base}/o/${args.organization.slug}/leads/${args.lead.id}`
  const campaign = [args.lead.utm_source, args.lead.utm_campaign].filter(Boolean).join(' · ')

  const en = args.organization.locale === 'en'
  const t = (bg: string, english: string) => en ? english : bg
  const rows = [
    [t('Име', 'Name'), args.lead.name],
    [t('Телефон', 'Phone'), args.lead.phone_e164],
    [t('Имейл', 'Email'), args.lead.email ?? '—'],
    [t('Кампания', 'Campaign'), campaign || '—'],
    // utm_content is where a landing page's ad URLs name the individual ad, so
    // reception and the owner see which creative produced the call without
    // opening the console. Shown as sent: the platform does not know ad names.
    [t('Реклама', 'Ad'), args.lead.utm_content || '—'],
  ]
    .map(
      ([label, value]) =>
        `<tr><td style="padding:4px 12px 4px 0;color:#6b6d68">${escapeHtml(label)}</td>` +
        `<td style="padding:4px 0"><strong>${escapeHtml(value)}</strong></td></tr>`,
    )
    .join('')

  /*
   * Whatever the page asked them, in the alert itself.
   *
   * Reception rings from this email; making them open the console first to see
   * that someone is ready to start in three months defeats the point of
   * sending it. Keys are humanised rather than translated - the platform does
   * not model any one client's questionnaire - and the landing page stores the
   * label the visitor read, so the values arrive readable.
   *
   * quiz_score is dropped: it routes priority, and a bare number beside a
   * patient's name invites being read as a judgement of them.
   */
  const answers = Object.entries(
    (args.lead.qualification ?? {}) as Record<string, string>,
  ).filter(([key]) => key !== 'quiz_score' && key !== 'quiz_source')

  const answerRows = answers
    .map(
      ([key, value]) =>
        `<tr><td style="padding:4px 12px 4px 0;color:#6b6d68">` +
        `${escapeHtml(key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()))}</td>` +
        `<td style="padding:4px 0"><strong>${escapeHtml(value)}</strong></td></tr>`,
    )
    .join('')

  const answerBlock = answers.length
    ? `<p style="margin-top:16px;font-weight:600">${t('Отговори от формата', 'Form answers')}</p>` +
      `<table style="border-collapse:collapse">${answerRows}</table>`
    : ''

  const html =
    `<div style="font-family:system-ui,sans-serif;font-size:14px;color:#1b1c1a">` +
    `<p>${t('Ново запитване за', 'New enquiry for')} ${escapeHtml(args.organization.name)}.</p>` +
    `<table style="border-collapse:collapse">${rows}</table>` +
    answerBlock +
    `<p style="margin-top:16px"><a href="${link}">${t('Отворете запитването', 'Open enquiry')}</a></p>` +
    `<p style="color:#6b6d68;font-size:12px">${t('Свържете се с клиента възможно най-скоро.', 'Contact the customer as soon as possible.')}` +
    `</p>` +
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
        to: [to],
        subject: `${t('Ново запитване', 'New enquiry')}: ${args.lead.name}`,
        html,
      }),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      console.error('[notify] Resend responded', res.status, {
        organization: args.organization.slug,
      })
    }
  } catch (err) {
    // Log the tenant and the failure, never the patient's details.
    console.error('[notify] request failed', { organization: args.organization.slug }, err)
  }
}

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

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export async function notifyNewLead(args: {
  organization: Pick<Organization, 'slug' | 'name' | 'notification_email' | 'timezone'>
  lead: Pick<Lead, 'id' | 'name' | 'phone_e164' | 'email' | 'utm_source' | 'utm_campaign'>
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY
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

  // Bulgarian: this is read by the clinic's reception, not by us.
  const rows = [
    ['Име', args.lead.name],
    ['Телефон', args.lead.phone_e164],
    ['Имейл', args.lead.email ?? '—'],
    ['Кампания', campaign || '—'],
  ]
    .map(
      ([label, value]) =>
        `<tr><td style="padding:4px 12px 4px 0;color:#6b6d68">${escapeHtml(label)}</td>` +
        `<td style="padding:4px 0"><strong>${escapeHtml(value)}</strong></td></tr>`,
    )
    .join('')

  const html =
    `<div style="font-family:system-ui,sans-serif;font-size:14px;color:#1b1c1a">` +
    `<p>Ново запитване за ${escapeHtml(args.organization.name)}.</p>` +
    `<table style="border-collapse:collapse">${rows}</table>` +
    `<p style="margin-top:16px"><a href="${link}">Отворете запитването</a></p>` +
    `<p style="color:#6b6d68;font-size:12px">Обадете се възможно най-скоро — ` +
    `шансът за записан час пада рязко след първия час.</p>` +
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
        subject: `Ново запитване: ${args.lead.name}`,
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

import { isSupportedCountry } from 'libphonenumber-js'

/**
 * Accepts what someone actually pastes — "example.com", "https://example.com/x"
 * — and stores the bare hostname. Returns null for anything unparseable so the
 * caller can tell "left blank" from "typed wrong".
 */
function normaliseDomain(value: string): string | null {
  if (!value) return null
  try {
    return new URL(value.includes('://') ? value : `https://${value}`).hostname.toLowerCase()
  } catch {
    return null
  }
}

export function organizationSettings(form: FormData) {
  const value = (key: string) => String(form.get(key) ?? '').trim()
  const client_type = value('client_type')
  const industry = value('industry')
  const locale = value('locale')
  const default_phone_country = value('default_phone_country').toUpperCase()
  const currency = value('currency').toUpperCase()
  const timezone = value('timezone')
  const rawDomain = value('domain')
  const domain = normaliseDomain(rawDomain)
  const notification_email = value('notification_email')
  const booking_alert_email = value('booking_alert_email')
  const patient_email_from = value('patient_email_from')
  const patient_email_reply_to = value('patient_email_reply_to')
  // People paste the number from Ads Manager, with or without its prefix.
  const rawAdAccount = value('meta_ad_account_id').replace(/\s/g, '')
  const meta_ad_account_id = rawAdAccount ? (rawAdAccount.startsWith('act_') ? rawAdAccount : `act_${rawAdAccount}`) : ''
  const report_email = value('report_email')
  if (!['lead_generation', 'ecommerce'].includes(client_type)) throw new Error('Choose a client type.')
  if (industry.length < 2 || industry.length > 80) throw new Error('Enter the client industry.')
  if (!['bg', 'en'].includes(locale)) throw new Error('Choose Bulgarian or English.')
  if (!isSupportedCountry(default_phone_country)) throw new Error('Enter a valid two-letter phone country, for example BG or GB.')
  if (!(Intl.supportedValuesOf('currency') as string[]).includes(currency)) throw new Error('Choose a valid ISO currency.')
  if (client_type === 'lead_generation' && new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits !== 2) throw new Error('Lead-generation sales currently support currencies with two decimal places. Ecommerce supports all configured currency precisions.')
  if (!timezone) throw new Error('Enter the client timezone.')
  if (rawDomain && !domain) throw new Error('Enter a valid domain, without a path.')
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }).format() } catch { throw new Error('Enter a valid IANA timezone.') }
  // Either a bare address or "Name <address>". Left empty, the client sends no
  // patient email at all, which is the correct state until their sending domain
  // is verified - mail from an unverified domain lands in spam and burns the
  // reputation of whatever domain did send it.
  const ADDRESS = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/
  const NAMED = /^[^<>]{1,80}<\s*[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+\s*>$/
  if (patient_email_from && !ADDRESS.test(patient_email_from) && !NAMED.test(patient_email_from)) {
    throw new Error('Patient email sender must be an address, or "Name <address>".')
  }
  if (patient_email_reply_to && !ADDRESS.test(patient_email_reply_to)) {
    throw new Error('Patient reply-to must be a plain email address.')
  }
  // The column and the sender have existed since 0003; nothing could set it,
  // so every client had it null and notifyNewLead logged and returned. A
  // notification nobody receives is worse than none, because it looks like one.
  if (notification_email && !ADDRESS.test(notification_email)) {
    throw new Error('New-lead notification must be a plain email address.')
  }
  // The clinic's address for "confirmed lead, call to book". Empty is valid and
  // means the stage change simply does not email anyone.
  if (booking_alert_email && !ADDRESS.test(booking_alert_email)) {
    throw new Error('Ready-to-book alert must be a plain email address.')
  }
  if (meta_ad_account_id && !/^act_[0-9]{5,25}$/.test(meta_ad_account_id)) {
    throw new Error('Meta ad account must be its number from Ads Manager, for example 1427308582653753 or act_1427308582653753.')
  }
  // One recipient, by design: the report is the clinic's, not a mailing list.
  if (report_email && !ADDRESS.test(report_email)) {
    throw new Error('Monthly report recipient must be a plain email address.')
  }
  return {
    client_type, industry, locale, default_phone_country, currency, timezone,
    // Nullable on purpose: a client can exist before its landing page does.
    domain,
    notification_email: notification_email || null,
    booking_alert_email: booking_alert_email || null,
    patient_email_from: patient_email_from || null,
    patient_email_reply_to: patient_email_reply_to || null,
    meta_ad_account_id: meta_ad_account_id || null,
    report_email: report_email || null,
  }
}

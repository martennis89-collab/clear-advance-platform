import { isSupportedCountry } from 'libphonenumber-js'

export function organizationSettings(form: FormData) {
  const value = (key: string) => String(form.get(key) ?? '').trim()
  const client_type = value('client_type')
  const industry = value('industry')
  const locale = value('locale')
  const default_phone_country = value('default_phone_country').toUpperCase()
  const currency = value('currency').toUpperCase()
  const timezone = value('timezone')
  if (!['lead_generation', 'ecommerce'].includes(client_type)) throw new Error('Choose a client type.')
  if (industry.length < 2 || industry.length > 80) throw new Error('Enter the client industry.')
  if (!['bg', 'en'].includes(locale)) throw new Error('Choose Bulgarian or English.')
  if (!isSupportedCountry(default_phone_country)) throw new Error('Enter a valid two-letter phone country, for example BG or GB.')
  if (!(Intl.supportedValuesOf('currency') as string[]).includes(currency)) throw new Error('Choose a valid ISO currency.')
  if (client_type === 'lead_generation' && new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits !== 2) throw new Error('Lead-generation sales currently support currencies with two decimal places. Ecommerce supports all configured currency precisions.')
  if (!timezone) throw new Error('Enter the client timezone.')
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }).format() } catch { throw new Error('Enter a valid IANA timezone.') }
  return { client_type, industry, locale, default_phone_country, currency, timezone }
}

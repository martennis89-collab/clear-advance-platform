import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export type LeadContactUpdate = {
  name?: string
  phone_e164?: string
  email?: string | null
}

export function validateLeadContactUpdate(
  value: unknown,
  defaultPhoneCountry = 'BG',
): { ok: true; update: LeadContactUpdate } | { ok: false; field: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, field: 'body' }
  const body = value as Record<string, unknown>
  const update: LeadContactUpdate = {}
  if (Object.hasOwn(body, 'name')) {
    if (typeof body.name !== 'string') return { ok: false, field: 'name' }
    const name = body.name.trim().slice(0, 120)
    if (name.length < 2) return { ok: false, field: 'name' }
    update.name = name
  }
  if (Object.hasOwn(body, 'phone')) {
    if (typeof body.phone !== 'string') return { ok: false, field: 'phone' }
    const raw = body.phone.startsWith('00') ? `+${body.phone.slice(2)}` : body.phone
    const parsed = parsePhoneNumberFromString(raw, defaultPhoneCountry as CountryCode)
    if (!parsed?.isValid()) return { ok: false, field: 'phone' }
    update.phone_e164 = parsed.number
  }
  if (Object.hasOwn(body, 'email')) {
    if (body.email === null || body.email === '') update.email = null
    else if (typeof body.email === 'string' && EMAIL_RE.test(body.email.trim())) {
      update.email = body.email.trim().slice(0, 254)
    } else return { ok: false, field: 'email' }
  }
  if (Object.keys(update).length === 0) return { ok: false, field: 'body' }
  return { ok: true, update }
}

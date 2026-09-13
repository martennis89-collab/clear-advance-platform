import { createHash } from 'node:crypto'

/**
 * What a partner may say when it provisions an organisation, and the workspace
 * id that organisation gets.
 *
 * A partner sends two things: its own reference for the organisation and a
 * display name. Everything else about the organisation - industry, currency,
 * timezone, language, client type - is fixed by the database function, because
 * a partner deciding those would be the start of a signup form.
 */

const EXTERNAL_REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/

export type ProvisionRequest =
  | { ok: true; value: { externalRef: string; name: string } }
  | { ok: false; field: 'body' | 'external_ref' | 'name' }

export function validateProvisionRequest(body: unknown): ProvisionRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, field: 'body' }
  const record = body as Record<string, unknown>
  const externalRef = typeof record.external_ref === 'string' ? record.external_ref.trim() : ''
  if (!EXTERNAL_REF.test(externalRef)) return { ok: false, field: 'external_ref' }
  const name = typeof record.name === 'string' ? record.name.trim().replace(/\s+/g, ' ') : ''
  if (name.length < 1 || name.length > 200) return { ok: false, field: 'name' }
  return { ok: true, value: { externalRef, name } }
}

// Bulgarian streamlined transliteration. Clinic names arrive in Cyrillic, and a
// workspace id of "zubite-a3f9c1" tells whoever reads the console nothing.
const CYRILLIC: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u',
  ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sht', ъ: 'a', ь: 'y', ю: 'yu', я: 'ya',
}

const SLUG_MAX = 48

/**
 * `<partner>-<readable name>-<6 hex>`, always valid for organizations.slug.
 *
 * The suffix is derived from the partner and its reference, not from the name,
 * so two clinics with the same name never collide and renaming a clinic on the
 * partner's side never changes the workspace id.
 */
export function partnerOrganizationSlug(partnerSlug: string, externalRef: string, name: string): string {
  const suffix = createHash('sha256').update(`${partnerSlug}:${externalRef}`).digest('hex').slice(0, 6)
  const readable = [...name.toLowerCase()]
    .map((char) => CYRILLIC[char] ?? char)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const room = SLUG_MAX - partnerSlug.length - suffix.length - 2
  const middle = readable.slice(0, Math.max(room, 0)).replace(/-+$/g, '')
  return [partnerSlug, middle, suffix].filter(Boolean).join('-')
}

import { FORMATS } from './types'

/**
 * Names for creatives and for Meta entities, built from stable identifiers.
 *
 *   CA_SNAP_INV_A04_C02_H03_STATIC45_V01
 *
 * Every part is a code that does not change when a display name does: the
 * agency, the client, the treatment, the angle, the concept, the hook, the
 * format and the version. A name can therefore be parsed back into what it
 * was, which is what lets an imported ad be matched to its concept.
 */

export interface NameParts {
  agency: string
  client: string
  treatment: string
  /** 'A04' */
  angle?: string | null
  /** 'C02' */
  concept?: string | null
  /** 'H03' */
  hook?: string | null
  /** A key of FORMATS, or an already-formed token. */
  format?: string | null
  version?: number | null
}

const clean = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')

export function creativeName(p: NameParts): string {
  const format = p.format ? (FORMATS[p.format]?.token ?? clean(p.format)) : null
  return [
    clean(p.agency), clean(p.client), clean(p.treatment),
    p.angle ? clean(p.angle) : null,
    p.concept ? clean(p.concept) : null,
    p.hook ? clean(p.hook) : null,
    format,
    p.version ? `V${String(p.version).padStart(2, '0')}` : null,
  ].filter(Boolean).join('_')
}

/** The reverse of creativeName, tolerant of missing middle parts. Null when the text is not one of ours. */
export function parseCreativeName(name: string): (NameParts & { format: string | null }) | null {
  const parts = name.trim().toUpperCase().split('_')
  if (parts.length < 3) return null
  const [agency, client, treatment, ...rest] = parts
  if (!/^[A-Z0-9]{2,6}$/.test(agency) || !/^[A-Z0-9]{2,8}$/.test(client) || !/^[A-Z0-9]{2,6}$/.test(treatment)) return null
  const find = (re: RegExp) => rest.find((x) => re.test(x)) ?? null
  const version = find(/^V\d{1,3}$/)
  const tokens = new Set(Object.values(FORMATS).map((f) => f.token))
  const token = rest.find((x) => tokens.has(x)) ?? null
  const format = token ? Object.entries(FORMATS).find(([, f]) => f.token === token)![0] : null
  return {
    agency, client, treatment,
    angle: find(/^A\d{2,3}$/), concept: find(/^C\d{2,3}$/), hook: find(/^H\d{2,3}$/),
    format, version: version ? Number(version.slice(1)) : null,
  }
}

/** Recommended Meta names. Recommendations: nothing here is sent to Meta. */
export function campaignName(agency: string, client: string, treatment: string, objective: string, geo?: string | null): string {
  return [clean(agency), clean(client), clean(treatment), clean(objective), geo ? clean(geo) : null].filter(Boolean).join('_')
}

export function adSetName(agency: string, client: string, treatment: string, audience = 'BROAD', geo?: string | null): string {
  return [clean(agency), clean(client), clean(treatment), clean(audience), geo ? clean(geo) : null].filter(Boolean).join('_')
}

/** 'INV-A04' -> 'A04'; 'INV-A04-C02' -> 'C02'. */
export const shortOf = (code: string): string => code.split('-').at(-1) ?? code

export function nextShort(prefix: 'A' | 'C' | 'H', existing: string[]): string {
  const max = existing.reduce((n, s) => Math.max(n, Number(/\d+$/.exec(s)?.[0] ?? 0)), 0)
  return `${prefix}${String(max + 1).padStart(2, '0')}`
}

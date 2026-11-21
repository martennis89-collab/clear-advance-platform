/**
 * A knowledge pack: the text an assistant starts from.
 *
 * Packs are files so that every change to what an assistant may say goes
 * through review like any other change. They are NOT what the assistant reads
 * at run time - `seedAssistant` copies them into `assistant_knowledge` as
 * DRAFTS, and a draft is never served to a visitor. Being in this file does
 * not make a sentence true or approved; a named person approving the row does.
 */

export interface PackEntry {
  slug: string
  category: string
  kind: 'clinical' | 'clinic' | 'commercial'
  title: string
  body: string
  /** Where the statement comes from, for whoever reviews it. */
  source: string
}

export interface SharedPack {
  service: string
  locale: 'bg' | 'en'
  entries: PackEntry[]
}

export interface TenantPack {
  /** Must match an existing organisation. Seeding never creates one. */
  organizationSlug: string
  service: string
  locale: 'bg' | 'en'
  allowedOrigins: string[]
  config: Record<string, unknown>
  entries: PackEntry[]
}

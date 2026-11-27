import { diversity } from '@/lib/marketing/brief'
import type { Research } from '@/lib/marketing/types'

/**
 * What a research record may hold. Pure. Importing a file of research is one
 * of the record imports (`/marketing/import/research`), planned by
 * `planResearchImport` in lib/marketing/imports.ts.
 *
 * Research here is public material a person saved by hand, or a file exported
 * from an official source. Nothing in this module fetches anything.
 */

export const MARKETS = ['Bulgaria', 'Romania', 'United Kingdom', 'United States', 'Spain', 'Germany', 'Australia']
export const PLATFORMS = ['meta', 'google', 'tiktok', 'youtube', 'linkedin', 'website']
export { RESEARCH_KINDS } from '@/lib/marketing/imports'
export const RESEARCH_STATUSES = ['unreviewed', 'reviewed', 'used', 'archived'] as const
export const ANALYSIS_FIELDS: [string, string, string][] = [
  ['strategic_idea', 'Strategic idea', 'The underlying reason this might work, in your own words. Not a description of the execution.'],
  ['motivation', 'Motivation it speaks to', ''],
  ['objection', 'Objection it answers', ''],
  ['awareness', 'Awareness level it assumes', ''],
  ['format', 'Format and why it suits the idea', ''],
  ['offer', 'Offer, as far as it can be seen', ''],
  ['relevance', 'Relevance to our clients', 'Which treatment or client this could inform, and what would have to be true for it to apply.'],
]

// The research import itself (planner, header matcher, value readers) lives with the other imports in lib/marketing/imports.ts.
export { RESEARCH_IMPORT_FIELDS as IMPORT_FIELDS, isoDay, planResearchImport, platformKey, webAddress, type ResearchRow } from '@/lib/marketing/imports'

/**
 * Where a proposed concept repeats the advertisement that prompted it. The
 * insight may be borrowed; the wording and the picture may not. Uses the same
 * internal comparison as the diversity check, pointed at the source.
 */
export function copiedFromSource(
  proposed: { idea: string; hook: string; visual: string },
  source: Pick<Research, 'copy' | 'headline' | 'visual_note'>,
): string[] {
  const subject = { label: 'Proposed concept', message: proposed.idea, hook: proposed.hook, visual: proposed.visual }
  const opening = source.copy?.split(/\n|(?<=[.!?])\s/)[0] ?? null
  const { findings } = diversity(subject, [
    { label: 'source', message: source.copy, hook: source.headline, visual: source.visual_note },
    { label: 'source opening', hook: opening },
    // A hook lifted from the body copy, or an idea that restates the headline, is the same copying the other way round.
    { label: 'source crossed', message: source.headline, hook: source.copy },
  ])
  const names: Record<string, string> = { message: 'the idea restates the source’s copy', hook: 'the hook repeats the source’s wording', 'visual approach': 'the visual repeats the source’s visual' }
  return [...new Set(findings.flatMap((f) => f.same))].filter((s) => names[s]).map((s) => names[s])
}

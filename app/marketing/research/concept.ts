import { diversity, type DiversitySubject } from '@/lib/marketing/brief'
import { list, type Db } from '@/lib/marketing/service'
import type { Angle, Concept, Hook } from '@/lib/marketing/types'

/**
 * The comparison shown before a concept is made from research, and run again
 * when it is saved. Kept out of actions.ts on purpose: everything exported
 * from a 'use server' file is callable from a browser, and this is a helper
 * that takes a database client, not an action.
 */

export interface ConceptDraft { angleId: string; title: string; idea: string; visual: string; hook: string; awareness: number | null; format: string | null; rationale: string }

/** The proposed concept beside what the playbook already holds. Read-only; the page shows it before anything is saved. */
export async function compareConceptDraft(db: Db, angle: Angle, draft: ConceptDraft): Promise<ReturnType<typeof diversity>> {
  const concepts = await list<Concept>(db.from('mkt_concepts').select('*').eq('playbook_id', angle.playbook_id).eq('archived', false), 'concepts')
  const hooks = concepts.length ? await list<Hook>(db.from('mkt_hooks').select('*').in('concept_id', concepts.map((c) => c.id)).eq('archived', false).order('short_code'), 'hooks') : []
  const existing: DiversitySubject[] = concepts.map((c) => ({
    id: c.id, label: `${c.code} — ${c.title}`, message: c.idea, hook: hooks.find((h) => h.concept_id === c.id)?.text ?? null, visual: c.visual, awareness: c.awareness,
  }))
  return diversity({ label: draft.title, message: draft.idea, hook: draft.hook, visual: draft.visual, awareness: draft.awareness }, existing)
}

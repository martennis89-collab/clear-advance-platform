'use server'

import { date, many, run, text } from '@/lib/marketing/actions'
import { MarketingError, log, must } from '@/lib/marketing/service'
import type { Playbook } from '@/lib/marketing/types'

/**
 * The review queue's writes. Marking starter content reviewed is a judgement
 * about whether a client may rely on it, so it needs 'approve'. The two
 * playbook sign-offs are about the whole master playbook and need
 * 'publish_master'; they are set here, by a person pressing the button, and
 * by nothing else in the code.
 */

const TABLES = { angle: 'mkt_angles', concept: 'mkt_concepts', hook: 'mkt_hooks', item: 'mkt_playbook_items' } as const
type Kind = keyof typeof TABLES
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** "angle:<id>" for each ticked row, or the one row whose own button was pressed. */
function targets(form: FormData): { kind: Kind; id: string }[] {
  const one = text(form, 'one')
  const raw = one ? [one] : many(form, 'sel')
  return [...new Set(raw)].flatMap((v) => {
    const [kind, id] = v.split(':')
    return kind in TABLES && UUID.test(id ?? '') ? [{ kind: kind as Kind, id }] : []
  })
}

export async function markReviewed(form: FormData) {
  await run(`/marketing/review${text(form, 'anchor') ? `#${text(form, 'anchor')}` : ''}`, 'approve', async ({ db }) => {
    const rows = targets(form)
    if (!rows.length) throw new MarketingError('Tick what you have reviewed first.')
    const counts: Record<string, number> = {}
    for (const kind of Object.keys(TABLES) as Kind[]) {
      const ids = rows.filter((r) => r.kind === kind).map((r) => r.id)
      if (!ids.length) continue
      const done = await must<unknown[]>(db.from(TABLES[kind]).update({ review_state: 'reviewed' }).in('id', ids).eq('review_state', 'needs_review').select('id'), kind)
      counts[kind] = done?.length ?? 0
    }
    const total = Object.values(counts).reduce((n, c) => n + c, 0)
    await log(db, 'review.marked_reviewed', {}, counts)
    return { ok: total ? `Marked ${total} as reviewed.` : 'Nothing changed: those were already reviewed.' }
  })
}

const SIGNOFFS = { language: 'Bulgarian copy read by a native speaker', clinical: 'Clinical review' } as const

/** A named person says they did it, on a date. The name is free text because the reviewer is often not a user of this workspace. */
export async function recordSignoff(form: FormData) {
  await run('/marketing/review', 'publish_master', async ({ db }) => {
    const kind = text(form, 'kind') as keyof typeof SIGNOFFS
    if (!(kind in SIGNOFFS)) throw new MarketingError('Unknown sign-off.')
    const by = text(form, 'by').slice(0, 120)
    if (!by) throw new MarketingError('Name the person who did the review.')
    const on = date(form, 'on')
    if (!on) throw new MarketingError('Give the date of the review.')
    if (on > new Date().toISOString().slice(0, 10)) throw new MarketingError('A review that has not happened yet cannot be recorded.')
    const id = text(form, 'playbook_id')
    const playbook = (UUID.test(id) ? await must(db.from('mkt_playbooks').select('id, sections').eq('id', id).maybeSingle(), 'playbook') : null) as Pick<Playbook, 'id' | 'sections'> | null
    if (!playbook) throw new MarketingError('That playbook does not exist.')
    const sections = { ...(playbook.sections ?? {}), [`_${kind}_reviewed_by`]: by, [`_${kind}_reviewed_on`]: on }
    const written = await must<unknown[]>(db.from('mkt_playbooks').update({ sections, updated_at: new Date().toISOString() }).eq('id', playbook.id).select('id'), 'playbook')
    if (!written?.length) throw new MarketingError('You do not have permission to do that.')
    // The reviewer's name is in the playbook, where it is shown; the audit row carries only what was signed and when.
    await log(db, 'playbook.signoff_recorded', { type: 'playbook', id: playbook.id }, { kind, on })
    return { ok: `${SIGNOFFS[kind]} recorded.` }
  })
}

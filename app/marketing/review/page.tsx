import Link from 'next/link'
import { BUTTON_PRIMARY, BUTTON_SMALL, CODE, Caveat, Empty, Field, Figure, GRID4, INPUT, LINK, Notice, PageHeader, Panel, ReviewTag, StatusTag, TABLE, TABLE_WRAP, TD, TH, Tag, fmtDate } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { list } from '@/lib/marketing/service'
import type { Angle, Concept, Hook, Knowledge, Playbook, PlaybookItem, Prompt, Treatment } from '@/lib/marketing/types'
import { markReviewed, recordSignoff } from './actions'

export const dynamic = 'force-dynamic'

/** Per playbook and kind, at most this many rows are listed; the count says how many there are. */
const LIMIT = 150

interface Row { kind: 'angle' | 'concept' | 'hook' | 'item'; id: string; code: string; text: string; sub?: string }

/**
 * Everything that needs a person's review before a client should rely on it:
 * starter angles, concepts, hooks and audience items; knowledge that is not
 * approved; prompts that are not approved; and the two human sign-offs on each
 * playbook. Nothing here is reviewed by the code: each mark is a person's.
 */
export default async function ReviewQueue({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const q = await searchParams
  const { db, can } = await requireMarketing()
  const [playbooks, treatments, angles, concepts, items, knowledge, prompts] = await Promise.all([
    list<Playbook>(db.from('mkt_playbooks').select('*'), 'playbooks'),
    list<Treatment>(db.from('mkt_treatments').select('*').order('sort'), 'treatments'),
    list<Angle>(db.from('mkt_angles').select('*').eq('review_state', 'needs_review').eq('archived', false).order('code'), 'angles'),
    list<Concept>(db.from('mkt_concepts').select('*').eq('review_state', 'needs_review').eq('archived', false).order('code'), 'concepts'),
    list<PlaybookItem>(db.from('mkt_playbook_items').select('*').eq('review_state', 'needs_review').eq('archived', false).order('sort'), 'items'),
    list<Knowledge>(db.from('mkt_knowledge').select('id, code, title, status, category, evidence_class, updated_at').in('status', ['draft', 'in_review']).order('code'), 'knowledge'),
    list<Prompt>(db.from('mkt_prompts').select('id, code, title, status, version, updated_at').in('status', ['draft']).order('code'), 'prompts'),
  ])
  const allConcepts = await list<Pick<Concept, 'id' | 'code' | 'playbook_id'>>(db.from('mkt_concepts').select('id, code, playbook_id').eq('archived', false), 'concepts')
  const hooks = await list<Hook>(db.from('mkt_hooks').select('*').eq('review_state', 'needs_review').eq('archived', false).order('short_code'), 'hooks')
  const conceptOf = new Map(allConcepts.map((c) => [c.id, c]))
  const approver = can('approve')
  const master = can('publish_master')
  const today = new Date().toISOString().slice(0, 10)

  // Starter playbooks first: they are the ones a client should not rely on yet.
  const groups = playbooks
    .map((p) => {
      const t = treatments.find((x) => x.id === p.treatment_id)
      const rows: Row[] = [
        ...angles.filter((a) => a.playbook_id === p.id).map((a) => ({ kind: 'angle' as const, id: a.id, code: a.code, text: a.title, sub: a.motivation })),
        ...concepts.filter((c) => c.playbook_id === p.id).map((c) => ({ kind: 'concept' as const, id: c.id, code: c.code, text: c.title, sub: c.idea })),
        ...hooks.filter((h) => conceptOf.get(h.concept_id)?.playbook_id === p.id).map((h) => ({ kind: 'hook' as const, id: h.id, code: `${conceptOf.get(h.concept_id)?.code}-${h.short_code}`, text: h.text })),
        ...items.filter((i) => i.playbook_id === p.id).map((i) => ({ kind: 'item' as const, id: i.id, code: `${i.kind}:${i.code}`, text: i.title, sub: i.body })),
      ]
      return { playbook: p, treatment: t, rows }
    })
    .filter((g) => g.treatment && !g.treatment.archived)
    .sort((a, b) => Number(a.playbook.maturity !== 'starter') - Number(b.playbook.maturity !== 'starter') || (a.treatment!.sort - b.treatment!.sort))
  const total = groups.reduce((n, g) => n + g.rows.length, 0)
  const unsigned = groups.reduce((n, g) => n + (g.playbook.sections?._language_reviewed_by ? 0 : 1) + (g.playbook.sections?._clinical_reviewed_by ? 0 : 1), 0)

  return (
    <>
      <PageHeader
        title="Review queue"
        lead="What needs a person's review before a client relies on it. Starter content was drafted to be checked, not as validated marketing intelligence; it stays labelled until someone with the right to approve marks it reviewed."
        crumbs={[['Marketing OS', '/marketing'], ['Tasks & approvals', '/marketing/tasks']]}
      />
      <Notice error={q.error} ok={q.ok} />

      <dl className={GRID4}>
        <Figure label="Library items needing review" value={total} note="Angles, concepts, hooks and audience items" />
        <Figure label="Playbook sign-offs missing" value={unsigned} note="Native-speaker reading and clinical review, two per playbook" />
        <Figure label="Knowledge not approved" value={knowledge.length} note="Draft or in review" />
        <Figure label="Prompts not approved" value={prompts.length} />
      </dl>

      {!approver ? <Caveat>Your role can read this queue but not mark anything reviewed. That needs the approve permission.</Caveat> : null}

      {groups.length === 0 ? (
        <Empty action={<Link href="/marketing/playbooks" className={LINK}>Treatment playbooks</Link>}>No playbooks yet. Load the master library first.</Empty>
      ) : groups.map(({ playbook, treatment, rows }) => {
        const anchor = `pb-${treatment!.code}`
        const signoff = (kind: 'language' | 'clinical') => playbook.sections?.[`_${kind}_reviewed_by`] ? { by: playbook.sections[`_${kind}_reviewed_by`], on: playbook.sections[`_${kind}_reviewed_on`] } : null
        return (
          <Panel
            key={playbook.id} id={anchor}
            title={`${treatment!.name}: ${playbook.title}`}
            note={`${rows.length} item${rows.length === 1 ? '' : 's'} need review · ${rows.filter((r) => r.kind === 'angle').length} angles, ${rows.filter((r) => r.kind === 'concept').length} concepts, ${rows.filter((r) => r.kind === 'hook').length} hooks, ${rows.filter((r) => r.kind === 'item').length} audience items`}
            actions={<>{playbook.maturity === 'starter' ? <Tag tone="wait">Starter</Tag> : <Tag tone="good">Developed</Tag>}<Link href={`/marketing/playbooks/${treatment!.code}`} className={BUTTON_SMALL}>Open playbook</Link></>}
          >
            <div className="flex flex-col gap-3">
              {playbook.maturity === 'starter' ? <Caveat>A starter playbook needs clinical and strategic review before a client relies on it. Its copy was drafted as a first version to check.</Caveat> : null}

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {(['language', 'clinical'] as const).map((kind) => {
                  const s = signoff(kind)
                  return (
                    <div key={kind} className="rounded border border-[var(--color-line)] p-3 text-sm">
                      <p className="font-medium">{kind === 'language' ? 'Bulgarian copy read by a native speaker' : 'Clinical review'}</p>
                      <p className="mt-1">{s ? <>Recorded: {s.by}{s.on ? `, ${fmtDate(s.on)}` : ''}</> : <Tag tone="wait">{kind === 'language' ? 'Bulgarian copy: not yet reviewed by a native speaker' : 'Clinical review: not recorded'}</Tag>}</p>
                      {master ? (
                        <form action={recordSignoff} className="mt-2 flex flex-wrap items-end gap-2">
                          <input type="hidden" name="playbook_id" value={playbook.id} />
                          <input type="hidden" name="kind" value={kind} />
                          <Field label="Who did it"><input name="by" required maxLength={120} className={`${INPUT} w-48`} placeholder={kind === 'language' ? 'Native speaker’s name' : 'Clinician’s name'} /></Field>
                          <Field label="On"><input name="on" type="date" required max={today} defaultValue={today} className={`${INPUT} w-auto`} /></Field>
                          <button type="submit" className={BUTTON_SMALL}>{s ? 'Record again' : 'Record'}</button>
                        </form>
                      ) : <p className="mt-1 text-xs text-[var(--color-muted)]">Recorded by a director or the agency owner.</p>}
                    </div>
                  )
                })}
              </div>

              {rows.length ? (
                <details open={rows.length <= 20}>
                  <summary className="cursor-pointer text-sm">{rows.length} to review{rows.length > LIMIT ? ` (the first ${LIMIT} are listed)` : ''}</summary>
                  <form action={markReviewed} className="mt-2 flex flex-col gap-2">
                    <input type="hidden" name="anchor" value={anchor} />
                    <div className={TABLE_WRAP}><table className={TABLE}>
                      <thead><tr><th className={TH}><span className="sr-only">Tick</span></th><th className={TH}>Kind</th><th className={TH}>Code</th><th className={TH}>Text</th><th className={TH}>State</th><th className={TH}><span className="sr-only">Action</span></th></tr></thead>
                      <tbody>{rows.slice(0, LIMIT).map((r) => (
                        <tr key={`${r.kind}:${r.id}`}>
                          <td className={TD}>{approver ? <input type="checkbox" name="sel" value={`${r.kind}:${r.id}`} aria-label={`Reviewed: ${r.code}`} /> : null}</td>
                          <td className={TD}>{r.kind === 'item' ? 'audience' : r.kind}</td>
                          <td className={`${TD} whitespace-nowrap`}><span className={CODE}>{r.code}</span></td>
                          <td className={`${TD} min-w-64`}><span lang={r.kind === 'hook' ? 'bg' : undefined} className="break-words">{r.text}</span>{r.sub ? <span className="block text-xs text-[var(--color-muted)]">{r.sub.slice(0, 160)}</span> : null}</td>
                          <td className={TD}><ReviewTag state="needs_review" /></td>
                          <td className={TD}>{approver ? <button type="submit" name="one" value={`${r.kind}:${r.id}`} className={BUTTON_SMALL}>Mark reviewed</button> : null}</td>
                        </tr>
                      ))}</tbody>
                    </table></div>
                    {approver ? <div><button type="submit" className={BUTTON_PRIMARY}>Mark ticked as reviewed</button></div> : null}
                  </form>
                </details>
              ) : <p className="text-sm text-[var(--color-muted)]">Every angle, concept, hook and audience item in this playbook is marked reviewed.</p>}
            </div>
          </Panel>
        )
      })}

      <Panel title="Knowledge not approved" note="Draft or in review. Approved on the item's own page, by someone who may change master knowledge.">
        {knowledge.length ? (
          <div className={TABLE_WRAP}><table className={TABLE}>
            <thead><tr><th className={TH}>Item</th><th className={TH}>Category</th><th className={TH}>Status</th><th className={TH}>Updated</th></tr></thead>
            <tbody>{knowledge.map((k) => (
              <tr key={k.id}>
                <td className={TD}><Link href={`/marketing/intelligence/${k.id}`} className={LINK}>{k.title}</Link> <span className={CODE}>{k.code}</span></td>
                <td className={TD}>{k.category.replaceAll('_', ' ')}</td>
                <td className={TD}><StatusTag status={k.status} /></td>
                <td className={`${TD} whitespace-nowrap`}>{fmtDate(k.updated_at)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <p className="text-sm text-[var(--color-muted)]">Every knowledge item is approved or archived.</p>}
      </Panel>

      <Panel title="Prompts not approved" note="A prompt that is not approved is never used to replace the built-in production standard." actions={<Link href="/marketing/settings?tab=prompts" className={BUTTON_SMALL}>Prompts in Settings</Link>}>
        {prompts.length ? (
          <ul className="flex flex-col gap-1 text-sm">
            {prompts.map((p) => <li key={p.id} className="flex flex-wrap items-baseline gap-2"><span className={CODE}>{p.code}</span> {p.title} <StatusTag status={p.status} /> <span className="text-xs text-[var(--color-muted)]">v{p.version}</span></li>)}
          </ul>
        ) : <p className="text-sm text-[var(--color-muted)]">Every prompt is approved or archived.</p>}
      </Panel>
    </>
  )
}

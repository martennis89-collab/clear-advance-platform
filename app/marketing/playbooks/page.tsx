import Link from 'next/link'
import { BUTTON, BUTTON_PRIMARY, CODE, Empty, Field, GRID2, INPUT, LINK, Notice, PageHeader, Panel, TABLE, TABLE_WRAP, TD, TH, Tag } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { list } from '@/lib/marketing/service'
import type { Playbook, Treatment } from '@/lib/marketing/types'
import { createTreatment, loadLibrary } from './actions'

export const dynamic = 'force-dynamic'

export default async function Playbooks({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const [{ db, can }, q] = await Promise.all([requireMarketing(), searchParams])
  const [treatments, playbooks, angles, concepts, hooks, assigned] = await Promise.all([
    list<Treatment>(db.from('mkt_treatments').select('*').order('sort').order('code'), 'treatments'),
    list<Playbook>(db.from('mkt_playbooks').select('*'), 'playbooks'),
    list<{ playbook_id: string }>(db.from('mkt_angles').select('playbook_id').eq('archived', false), 'angles'),
    // Master concepts only: what a client's own work produced is not part of the library's count.
    list<{ id: string; playbook_id: string }>(db.from('mkt_concepts').select('id, playbook_id').eq('archived', false).is('client_id', null), 'concepts'),
    list<{ concept_id: string }>(db.from('mkt_hooks').select('concept_id').eq('archived', false), 'hooks'),
    list<{ treatment_id: string }>(db.from('mkt_client_treatments').select('treatment_id').neq('status', 'archived'), 'client treatments'),
  ])
  const count = <T,>(rows: T[], key: (row: T) => string) => rows.reduce((m, r) => m.set(key(r), (m.get(key(r)) ?? 0) + 1), new Map<string, number>())
  const playbookOf = new Map(playbooks.map((p) => [p.treatment_id, p]))
  const conceptPlaybook = new Map(concepts.map((c) => [c.id, c.playbook_id]))
  const anglesBy = count(angles, (a) => a.playbook_id)
  const conceptsBy = count(concepts, (c) => c.playbook_id)
  const hooksBy = count(hooks.filter((h) => conceptPlaybook.has(h.concept_id)), (h) => conceptPlaybook.get(h.concept_id)!)
  const clientsBy = count(assigned, (a) => a.treatment_id)

  const loadButton = can('publish_master') ? (
    <form action={loadLibrary}><button type="submit" className={treatments.length ? BUTTON : BUTTON_PRIMARY}>Load / update master library</button></form>
  ) : null

  return (
    <>
      <PageHeader
        title="Treatment playbooks"
        lead="One playbook per treatment: its angles (the strategic reasons a patient may engage), the concepts that express them and the hooks that open them. Clients inherit a published version of a playbook; nothing here is copied to them."
        actions={loadButton}
      />
      <Notice error={q.error} ok={q.ok} />

      {treatments.length ? (
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead>
              <tr>
                <th className={TH}>Code</th><th className={TH}>Treatment</th><th className={TH}>Maturity</th><th className={TH}>Angles</th><th className={TH}>Concepts</th>
                <th className={TH}>Hooks</th><th className={TH}>Published</th><th className={TH}>Clients</th>
              </tr>
            </thead>
            <tbody>
              {treatments.map((t) => {
                const p = playbookOf.get(t.id)
                return (
                  <tr key={t.id} className={t.archived ? 'text-[var(--color-muted)]' : undefined}>
                    <td className={TD}><span className={CODE}>{t.code}</span></td>
                    <td className={`${TD} min-w-48`}>
                      <Link href={`/marketing/playbooks/${t.code}`} className={LINK}>{t.name}</Link>
                      {t.name_bg ? <span className="ml-2 text-xs text-[var(--color-muted)]" lang="bg">{t.name_bg}</span> : null}
                      {t.kind === 'b2b' ? <span className="ml-2"><Tag>B2B</Tag></span> : null}
                      {t.archived ? <span className="ml-2"><Tag>Archived</Tag></span> : null}
                    </td>
                    <td className={TD}>
                      {!p ? <Tag tone="wait">No playbook yet</Tag>
                        : p.maturity === 'starter' ? <Tag tone="wait" title="Drafted to be reviewed. Not validated marketing intelligence.">Starter — needs clinical and strategic review</Tag>
                        : <Tag tone="good">Developed</Tag>}
                    </td>
                    <td className={`${TD} tabular-nums`}>{p ? (anglesBy.get(p.id) ?? 0) : '—'}</td>
                    <td className={`${TD} tabular-nums`}>{p ? (conceptsBy.get(p.id) ?? 0) : '—'}</td>
                    <td className={`${TD} tabular-nums`}>{p ? (hooksBy.get(p.id) ?? 0) : '—'}</td>
                    <td className={`${TD} whitespace-nowrap`}>
                      {!p ? '—' : p.published_version ? <Link href={`/marketing/playbooks/${t.code}?tab=versions`} className={LINK}>v{p.published_version}</Link> : <span className="text-[var(--color-muted)]">Not published</span>}
                    </td>
                    <td className={`${TD} tabular-nums`}>{clientsBy.get(t.id) ?? 0}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty action={loadButton}>
          The master library is not loaded yet. Loading it adds the agency&apos;s treatments with their starter playbooks, angles, concepts and hooks, and the starting knowledge items.
          Starter content arrives labelled as needing review: it is a first draft to work from, not validated intelligence.
          {can('publish_master') ? '' : ' Loading it needs the permission to publish master intelligence; ask the agency owner or marketing director.'}
        </Empty>
      )}

      <Panel title="About loading the library">
        <p className="max-w-3xl text-sm text-[var(--color-muted)]">
          &ldquo;Load / update master library&rdquo; only adds what is missing. Each treatment, angle, concept, knowledge item and prompt is recognised by its stable code; a row that is already
          here is left exactly as it is, including every edit made to it, and nothing is ever removed. It is safe to run again after an update. It does not publish a playbook version and does
          not change what any client works from.
        </p>
      </Panel>

      {can('write') ? (
        <details className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">New treatment</summary>
          <form action={createTreatment} className="flex flex-col gap-4 border-t border-[var(--color-line)] p-4">
            <p className="max-w-3xl text-xs text-[var(--color-muted)]">Adds the treatment and an empty playbook, labelled a starter until it has been reviewed. Angles, concepts and hooks are added on the playbook&apos;s page.</p>
            <div className={GRID2}>
              <Field label="Code" hint="2-6 capital letters or digits. Part of every creative name; it cannot be changed later.">
                <input name="code" required pattern="[A-Za-z0-9]{2,6}" maxLength={6} placeholder="INV" className={`${INPUT} font-mono uppercase`} />
              </Field>
              <Field label="Kind">
                <select name="treatment_kind" defaultValue="treatment" className={INPUT}>
                  <option value="treatment">Treatment (for patients)</option>
                  <option value="b2b">B2B (the agency&apos;s own marketing)</option>
                </select>
              </Field>
              <Field label="Name"><input name="name" required className={INPUT} /></Field>
              <Field label="Name in Bulgarian"><input name="name_bg" lang="bg" className={INPUT} /></Field>
            </div>
            <div><button type="submit" className={BUTTON_PRIMARY}>Add treatment</button></div>
          </form>
        </details>
      ) : null}
    </>
  )
}

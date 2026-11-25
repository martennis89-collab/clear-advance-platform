import Link from 'next/link'
import { StrategyAnchor } from '@/components/marketing/strategy-anchor'
import { ConfidenceTag } from '@/components/marketing/strategy-tags'
import { BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, BUTTON_SMALL, CODE, Empty, Fact, Field, GRID2, INPUT, LINK, Notice, PageHeader, Panel, StatusTag, TEXTAREA, Tag, fmtDate } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { hrefFor } from '@/lib/marketing/links'
import { list } from '@/lib/marketing/service'
import type { Learning, Treatment } from '@/lib/marketing/types'
import { addLearning, approveLearning, proposeLearning, rejectLearning, reopenLearning, saveLearning } from './actions'

export const dynamic = 'force-dynamic'

const GROUPS: [Learning['status'], string, string][] = [
  ['proposed', 'Proposed for the master library', 'Waiting for someone who may publish master intelligence to approve or reject.'],
  ['observation', 'Observations', 'What was seen, at one clinic or in one test. Not a rule for anyone else.'],
  ['approved', 'Approved as master intelligence', 'Each became a knowledge item that cites its experiment. Edit it there.'],
  ['rejected', 'Rejected', 'Kept on record so the same idea is not proposed again without new evidence.'],
]
const MUTED = 'text-[var(--color-muted)]'
type Ref = { id: string; code: string; title: string }

function LearningFields({ learning }: { learning?: Learning }) {
  return (
    <div className={GRID2}>
      <Field label="Title" wide><input name="title" required defaultValue={learning?.title} className={INPUT} /></Field>
      <Field label="Outcome" hint="What happened, in plain words."><textarea name="outcome" required defaultValue={learning?.outcome} className={TEXTAREA} /></Field>
      <Field label="Evidence" hint="The figures or records it rests on, and where they came from."><textarea name="evidence" defaultValue={learning?.evidence} className={TEXTAREA} /></Field>
      <Field label="Limitations" hint="Why it might not hold: small numbers, one clinic, an observational test, things that changed."><textarea name="limitations" defaultValue={learning?.limitations} className={TEXTAREA} /></Field>
      <Field label="How to apply it"><textarea name="application" defaultValue={learning?.application} className={TEXTAREA} /></Field>
      <Field label="When not to apply it"><textarea name="not_when" defaultValue={learning?.not_when} className={TEXTAREA} /></Field>
      <div className="flex flex-col gap-3">
        <Field label="Confidence">
          <select name="confidence" defaultValue={learning?.confidence ?? 'low'} className={INPUT}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select>
        </Field>
        <Field label="Review date" hint="When to look at it again."><input name="review_date" type="date" defaultValue={learning?.review_date ?? ''} className={INPUT} /></Field>
      </div>
    </div>
  )
}

export default async function Learnings({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const [{ db, can }, q] = await Promise.all([requireMarketing(), searchParams])
  const [learnings, treatments, clients] = await Promise.all([
    list<Learning>(db.from('mkt_learnings').select('*').order('created_at', { ascending: false }).limit(500), 'learnings'),
    list<Treatment>(db.from('mkt_treatments').select('*').order('sort'), 'treatments'),
    list<{ id: string; code: string; name: string }>(db.from('mkt_clients').select('id, code, name').order('name'), 'clients'),
  ])
  const ids = (key: 'angle_id' | 'concept_id' | 'experiment_id') => [...new Set(learnings.map((l) => l[key]).filter((x): x is string => Boolean(x)))]
  const [angles, concepts, experiments] = await Promise.all([
    ids('angle_id').length ? list<Ref>(db.from('mkt_angles').select('id, code, title').in('id', ids('angle_id')), 'angles') : Promise.resolve([]),
    ids('concept_id').length ? list<Ref>(db.from('mkt_concepts').select('id, code, title').in('id', ids('concept_id')), 'concepts') : Promise.resolve([]),
    ids('experiment_id').length ? list<{ id: string; title: string; design: string }>(db.from('mkt_experiments').select('id, title, design').in('id', ids('experiment_id')), 'experiments') : Promise.resolve([]),
  ])
  const today = new Date().toISOString().slice(0, 10)

  return (
    <>
      <PageHeader
        title="Learnings"
        lead="What the agency's own work has shown. A learning from one clinic is an observation until it is reviewed: it says what happened there, with its evidence and its limits. It becomes master intelligence, applied to other clients, only when someone with that permission approves it."
      />
      <Notice error={q.error} ok={q.ok} />
      {/* Rows sit inside closed groups; a link to one learning opens its way in. */}
      <StrategyAnchor />

      {can('write') ? (
        <details className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">Add a learning by hand</summary>
          <form action={addLearning} className="flex flex-col gap-4 border-t border-[var(--color-line)] p-4">
            <p className={`max-w-3xl text-xs ${MUTED}`}>For something learnt outside a recorded experiment. It is saved as an observation and marked as entered by hand. Evaluating an experiment in the testing lab writes its learning here on its own.</p>
            <LearningFields />
            <div className={GRID2}>
              <Field label="Client" hint="Where it was seen, if at one client.">
                <select name="client_id" defaultValue="" className={INPUT}><option value="">Not one client</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
              </Field>
              <Field label="Treatment">
                <select name="treatment_id" defaultValue="" className={INPUT}><option value="">Any</option>{treatments.map((t) => <option key={t.id} value={t.id}>{t.code} · {t.name}</option>)}</select>
              </Field>
            </div>
            <div><button type="submit" className={BUTTON_PRIMARY}>Record observation</button></div>
          </form>
        </details>
      ) : null}

      {learnings.length ? GROUPS.map(([status, title, note]) => {
        const rows = learnings.filter((l) => l.status === status)
        if (!rows.length) return null
        return (
          <Panel key={status} id={status} title={`${title} (${rows.length})`} note={note}>
            <div className="flex flex-col gap-3">
              {rows.map((l) => {
                const treatment = treatments.find((t) => t.id === l.treatment_id)
                const angle = angles.find((a) => a.id === l.angle_id)
                const concept = concepts.find((c) => c.id === l.concept_id)
                const client = clients.find((c) => c.id === l.client_id)
                const experiment = experiments.find((e) => e.id === l.experiment_id)
                return (
                  <article key={l.id} id={l.id} className="scroll-mt-4 rounded border border-[var(--color-line)] p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="min-w-0 break-words text-sm font-medium">{l.title}</h3>
                      <StatusTag status={l.status} /><ConfidenceTag value={l.confidence} />
                      {l.dimensions?.design === 'observational' ? <Tag tone="wait" title="Delivery was chosen by the platform, not randomised. A difference is not a measured effect.">Observational</Tag> : null}
                      {l.dimensions?.design === 'controlled' ? <Tag tone="info">Controlled test</Tag> : null}
                      {l.dimensions?.origin === 'manual' ? <Tag>Entered by hand</Tag> : null}
                      {l.review_date && l.review_date <= today && l.status !== 'rejected' ? <Tag tone="wait">Review due</Tag> : null}
                    </div>
                    <p className={`mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs ${MUTED}`}>
                      {client ? <span>Seen at <Link href={`/marketing/clients/${client.code}`} className={LINK}>{client.name}</Link></span> : <span>No single client</span>}
                      {treatment ? <span>Treatment <Link href={`/marketing/playbooks/${treatment.code}`} className={LINK}>{treatment.code}</Link></span> : null}
                      {angle ? <span>Angle <Link href={hrefFor('angle', angle.id, angle.code)} className={LINK}>{angle.code}</Link> {angle.title}</span> : null}
                      {concept ? <span>Concept <Link href={hrefFor('concept', concept.id, concept.code)} className={LINK}>{concept.code}</Link> {concept.title}</span> : null}
                      {experiment ? <span>Experiment <Link href={hrefFor('experiment', experiment.id)} className={LINK}>{experiment.title}</Link></span> : l.experiment_id ? <span>Experiment no longer on file</span> : null}
                      <span>Recorded {fmtDate(l.created_at)}</span>
                      {l.review_date ? <span>Review {fmtDate(l.review_date)}</span> : null}
                    </p>
                    <dl className={`mt-3 ${GRID2}`}>
                      <Fact label="Outcome">{l.outcome}</Fact>
                      <Fact label="Evidence">{l.evidence}</Fact>
                      <Fact label="Limitations">{l.limitations}</Fact>
                      <Fact label="How to apply it">{l.application}</Fact>
                      <Fact label="When not to apply it">{l.not_when}</Fact>
                      {l.knowledge_id ? <Fact label="Knowledge item"><Link href={hrefFor('knowledge', l.knowledge_id)} className={LINK}>Open the master intelligence item <span className={CODE}>LEARN-{l.id.slice(0, 8).toUpperCase()}</span></Link></Fact> : null}
                    </dl>

                    <div className="mt-3 flex flex-wrap items-start gap-2">
                      {l.status === 'observation' && can('write') ? (
                        <form action={proposeLearning}><input type="hidden" name="id" value={l.id} /><button type="submit" className={BUTTON_SMALL}>Propose for master</button></form>
                      ) : null}
                      {(l.status === 'observation' || l.status === 'proposed') && can('publish_master') ? (
                        <form action={approveLearning}><input type="hidden" name="id" value={l.id} /><button type="submit" className={BUTTON_SMALL}>Approve as master intelligence</button></form>
                      ) : null}
                      {(l.status === 'observation' || l.status === 'proposed') && can('publish_master') ? (
                        <form action={rejectLearning}><input type="hidden" name="id" value={l.id} /><button type="submit" className={BUTTON_DANGER}>Reject</button></form>
                      ) : null}
                      {(l.status === 'proposed' && can('write')) || (l.status === 'rejected' && can('publish_master')) ? (
                        <form action={reopenLearning}><input type="hidden" name="id" value={l.id} /><button type="submit" className={BUTTON_SMALL}>Return to observation</button></form>
                      ) : null}
                      {l.status !== 'approved' && can('write') ? (
                        <details className="w-full rounded border border-[var(--color-line)]">
                          <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Edit</summary>
                          <form action={saveLearning} className="flex flex-col gap-3 border-t border-[var(--color-line)] p-3">
                            <input type="hidden" name="id" value={l.id} />
                            <LearningFields learning={l} />
                            <div><button type="submit" className={BUTTON}>Save learning</button></div>
                          </form>
                        </details>
                      ) : null}
                    </div>
                  </article>
                )
              })}
            </div>
          </Panel>
        )
      }) : (
        <Empty action={<Link href="/marketing/testing" className={BUTTON}>Go to the testing lab</Link>}>
          No learnings yet. One is written each time an experiment is evaluated with a learning, as an observation; or add one by hand above.
        </Empty>
      )}
    </>
  )
}

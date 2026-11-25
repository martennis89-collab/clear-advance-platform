import Link from 'next/link'
import {
  ApplicabilityTag, BUTTON_SMALL, CODE, Empty, EvidenceTag, Field, GRID2, INPUT, LINK, OperationalTag, Panel, ReviewTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag, fmtDate,
} from '@/components/marketing/ui'
import { loadMatrix, type MatrixConcept, type MatrixTreatment } from '@/lib/marketing/matrix'
import { list, type Db } from '@/lib/marketing/service'
import { awarenessCoverage, type CellSummary } from '@/lib/marketing/status'
import { APPLICABILITY_LABELS, AWARENESS, EVIDENCE, EVIDENCE_LABELS, OPERATIONAL, OPERATIONAL_LABELS, type Client, type ClientTreatment, type Concept, type Override } from '@/lib/marketing/types'
import { saveWording, setApplicability, setManualStatus, setPlanned } from '../actions'
import { WORDING_FIELDS } from '../fields'

/**
 * This client's coverage of what it inherits: every angle and concept of each
 * treatment, with the three statuses side by side, and the place where the
 * client's differences from the master library are recorded.
 *
 * The statuses are derived from linked records. The forms here do not edit
 * them; they record a person's decision (applicability), a plan, the client's
 * own wording, or - with a reason that is then shown - a status set by hand.
 */
export async function MatrixTab({ db, client, writable, focus }: { db: Db; client: Client; writable: boolean; focus?: string }) {
  const matrix = await loadMatrix(db, { clientId: client.id })
  const ctIds = matrix.treatments.flatMap((t) => t.columns.map((c) => c.ct.id))
  const overrides = ctIds.length
    ? await list<Override>(db.from('mkt_client_overrides').select('*').in('client_treatment_id', ctIds).eq('entity_type', 'concept'), 'overrides')
    : []
  const overrideOf = new Map(overrides.map((o) => [`${o.client_treatment_id}:${o.entity_id}`, o]))

  if (!matrix.treatments.length) {
    return (
      <Empty action={<Link href={`/marketing/clients/${client.code}?tab=treatments`} className={LINK}>Add a treatment</Link>}>
        Nothing to cover yet. The matrix shows the angles and concepts this client inherits from the playbooks of its treatments, and none is assigned.
      </Empty>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <Legend />
      {matrix.treatments.map((t) => (
        <TreatmentBlock key={t.treatment.id} t={t} client={client} writable={writable} focus={focus} overrideOf={overrideOf} />
      ))}
    </div>
  )
}

function Legend() {
  return (
    <details className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-2.5 text-sm">
      <summary className="cursor-pointer font-medium">How to read the three statuses</summary>
      <div className="mt-2 flex flex-col gap-1.5 text-[var(--color-muted)]">
        <p><span className="text-[var(--color-ink)]">Operational</span> is what is being done: it follows from the briefs, creatives and ads linked to the concept for this client. Published is not delivering; an ad counts as active delivery only when delivery was observed.</p>
        <p><span className="text-[var(--color-ink)]">Evidence</span> is what testing has shown: it follows from evaluated experiments. A running experiment with no evaluation is insufficient data.</p>
        <p><span className="text-[var(--color-ink)]">Applicability</span> is whether the concept suits this client: a person&apos;s decision, or otherwise held for review when it needs a fact that is not verified on the Profile tab.</p>
        <p>A status marked * was set by hand; its reason is shown with it.</p>
      </div>
    </details>
  )
}

function TreatmentBlock({ t, client, writable, focus, overrideOf }: { t: MatrixTreatment; client: Client; writable: boolean; focus?: string; overrideOf: Map<string, Override> }) {
  const ct = t.columns[0].ct
  const unique = new Map<string, MatrixConcept>()
  for (const a of t.angles) for (const c of a.concepts) if (c.cells[client.id]) unique.set(c.concept.id, c)
  const concepts = [...unique.values()]
  const coverage = awarenessCoverage(concepts.map((c) => ({ awareness: c.concept.awareness, active: c.cells[client.id].activeAds > 0 })))
  const activeTotal = concepts.filter((c) => c.cells[client.id].activeAds > 0).length
  const top = [...coverage].sort((a, b) => b.active - a.active)[0]
  const widest = [...coverage].sort((a, b) => b.total - a.total)[0]
  const anchored = new Set<string>()

  return (
    <Panel
      title={t.treatment.name}
      note={`${t.angles.length} angles, ${concepts.length} concepts. Playbook version ${ct.playbook_version}.`}
      actions={<Link href={`/marketing/matrix?treatment=${t.treatment.code}&client=${client.code}`} className={BUTTON_SMALL}>Compare with other clients</Link>}
    >
      <div className="flex flex-col gap-4">
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">Awareness coverage</h3>
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Awareness level</th><th className={`${TH} text-right`}>Concepts inherited</th><th className={`${TH} text-right`}>With an ad delivering</th></tr></thead>
              <tbody>
                {coverage.map((c) => (
                  <tr key={c.level}>
                    <td className={TD}>{c.level}. {AWARENESS[c.level]}</td>
                    <td className={`${TD} text-right tabular-nums`}>{c.total}</td>
                    <td className={`${TD} text-right tabular-nums`}>{c.active}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-sm text-[var(--color-muted)]">
            {activeTotal > 0
              ? `Delivery is concentrated at "${AWARENESS[top.level]}": ${top.active} of the ${activeTotal} concepts with an ad delivering address it.${coverage.some((c) => c.active === 0 && c.total > 0) ? ` No concept is delivering at: ${coverage.filter((c) => c.active === 0 && c.total > 0).map((c) => AWARENESS[c.level]).join(', ')}.` : ''}`
              : `Nothing is delivering for this treatment, so there is no concentration to report. The inherited concepts are most numerous at "${AWARENESS[widest.level]}" (${widest.total}).`}
            {' '}A concept can address more than one level, so the columns do not add up to the number of concepts.
          </p>
        </section>

        <section className="flex flex-col gap-2">
          {t.angles.map((a) => {
            const cell = a.cells[client.id]
            const rows = a.concepts.filter((c) => c.cells[client.id])
            return (
              <details key={a.angle.id} open={rows.some((c) => c.concept.id === focus)} className="rounded border border-[var(--color-line)]">
                <summary className="flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-sm">
                  <span className={CODE}>{a.angle.code}</span>
                  <span className="font-medium">{a.angle.title}</span>
                  <span className="text-xs text-[var(--color-muted)]">{rows.length} {rows.length === 1 ? 'concept' : 'concepts'}</span>
                  {cell ? <span className="flex flex-wrap gap-1"><OperationalTag status={cell.operational} manual={cell.manual.operational} /><EvidenceTag status={cell.evidence} manual={cell.manual.evidence} /></span> : null}
                </summary>
                <div className="flex flex-col divide-y divide-[var(--color-line)] border-t border-[var(--color-line)]">
                  {rows.length === 0 ? <p className="px-3 py-3 text-sm text-[var(--color-muted)]">No concept expresses this angle yet. Concepts are added in the playbook.</p> : null}
                  {rows.map((c) => {
                    const first = !anchored.has(c.concept.id)
                    anchored.add(c.concept.id)
                    return (
                      <ConceptRow
                        key={c.concept.id} id={first ? `c-${c.concept.id}` : undefined}
                        concept={c.concept} primary={c.primary} cell={c.cells[client.id]} ct={ct} client={client} writable={writable}
                        override={overrideOf.get(`${ct.id}:${c.concept.id}`) ?? null} open={c.concept.id === focus}
                      />
                    )
                  })}
                </div>
              </details>
            )
          })}
        </section>
      </div>
    </Panel>
  )
}

/** The master text of each field the client may reword, and what is in force for this client. */
function effective(concept: Concept, override: Override | null): { key: string; label: string; master: string; value: string; overridden: boolean }[] {
  const master: Record<string, string> = {
    idea: concept.idea, primary_text: concept.primary_text ?? '', headline: concept.headline ?? '', visual: concept.visual,
    // The master library has no separate core message: a brief takes the headline, or the hook when there is none.
    core_message: concept.headline ?? '',
  }
  return WORDING_FIELDS.map(([key, label]) => {
    const own = override?.fields?.[key]?.trim() ?? ''
    return { key, label, master: master[key], value: own || master[key], overridden: Boolean(own) }
  })
}

function ConceptRow({ id, concept, primary, cell, ct, client, writable, override, open }: {
  id?: string; concept: Concept; primary: boolean; cell: CellSummary; ct: ClientTreatment; client: Client; writable: boolean; override: Override | null; open: boolean
}) {
  const back = `/marketing/clients/${client.code}?tab=matrix&concept=${concept.id}#c-${concept.id}`
  const planned = override?.fields?.planned === 'yes'
  const config = effective(concept, override)
  const hidden = (
    <>
      <input type="hidden" name="code" value={client.code} />
      <input type="hidden" name="ct" value={ct.id} />
      <input type="hidden" name="concept" value={concept.id} />
      <input type="hidden" name="back" value={back} />
    </>
  )
  return (
    <div id={id} className="flex scroll-mt-4 flex-col gap-2 px-3 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className={CODE}>{concept.code}</span>
        <span className="font-medium">{concept.title}</span>
        {!primary ? <Tag title="This concept's primary angle is another one; it also serves this angle.">Also serves this angle</Tag> : null}
        {concept.client_id ? <Tag tone="info">This client&apos;s own concept</Tag> : null}
        <ReviewTag state={concept.review_state} />
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <OperationalTag status={cell.operational} manual={cell.manual.operational} />
        <EvidenceTag status={cell.evidence} manual={cell.manual.evidence} />
        <ApplicabilityTag status={cell.applicability} reason={cell.applicabilityReason} />
        {planned ? <Tag tone="info">In the plan</Tag> : null}
      </div>
      {cell.applicabilityReason ? <p className="text-xs text-[var(--color-muted)]">Applicability: {cell.applicabilityReason}{override?.applicability ? ' (decided by a person)' : ' (by rule)'}</p> : null}
      {cell.manual.operational || cell.manual.evidence ? <p className="text-xs text-amber-900">Status set by hand: {cell.manual.reason ?? 'no reason recorded'}</p> : null}
      <p className="text-xs text-[var(--color-muted)]">
        {cell.creatives} {cell.creatives === 1 ? 'creative' : 'creatives'} · {cell.activeAds} {cell.activeAds === 1 ? 'ad' : 'ads'} delivering · {cell.runningExperiments} running, {cell.completedExperiments} completed {cell.completedExperiments === 1 ? 'experiment' : 'experiments'} · last tested {fmtDate(cell.lastTested)}
      </p>
      <div className="flex flex-wrap gap-2 text-xs">
        <Link href={`/marketing/studio?client=${client.code}&concept=${concept.id}`} className={BUTTON_SMALL}>Create brief</Link>
        <Link href={`/marketing/matrix/cell?ct=${ct.id}&concept=${concept.id}`} className={BUTTON_SMALL}>Everything linked</Link>
      </div>

      <details open={open}>
        <summary className={`cursor-pointer text-xs ${LINK}`}>Effective configuration{config.some((f) => f.overridden) ? ' (has client wording)' : ''}</summary>
        <dl className="mt-2 flex flex-col gap-2 rounded bg-[var(--color-page)] p-3 text-sm">
          {config.map((f) => (
            <div key={f.key} className="flex flex-col gap-0.5">
              <dt className="flex items-center gap-1.5 text-xs text-[var(--color-muted)]">{f.label}{f.overridden ? <Tag tone="info">Overridden for this client</Tag> : <span>· master</span>}</dt>
              <dd className="whitespace-pre-wrap break-words">{f.value || <span className="text-[var(--color-muted)]">—</span>}</dd>
              {f.overridden && f.master ? <dd className="whitespace-pre-wrap break-words text-xs text-[var(--color-muted)]">Master: {f.master}</dd> : null}
            </div>
          ))}
        </dl>
      </details>

      {writable ? (
        <details open={open}>
          <summary className={`cursor-pointer text-xs ${LINK}`}>Change for this client</summary>
          <div className="mt-2 grid grid-cols-1 gap-3 lg:grid-cols-2">
            <form action={setApplicability} className="flex flex-col gap-2 rounded border border-[var(--color-line)] p-3">
              {hidden}
              <h4 className="text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">Applicability</h4>
              <Field label="Does this concept suit this client?">
                <select name="applicability" defaultValue={override?.applicability ?? cell.applicability} className={INPUT}>
                  {Object.entries(APPLICABILITY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </Field>
              <Field label="Reason" hint="Shown wherever this decision is.">
                <input name="reason" defaultValue={override?.applicability_reason ?? ''} className={INPUT} />
              </Field>
              <div className="flex flex-wrap gap-2">
                <button type="submit" className={BUTTON_SMALL}>Set applicability</button>
                {override?.applicability ? <button type="submit" name="clear" value="1" className={BUTTON_SMALL}>Clear, back to the rule</button> : null}
              </div>
            </form>

            <div className="flex flex-col gap-3">
              <form action={setPlanned} className="flex flex-col gap-2 rounded border border-[var(--color-line)] p-3">
                {hidden}
                <h4 className="text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">Plan</h4>
                <p className="text-xs text-[var(--color-muted)]">{planned ? 'In this client\'s plan.' : 'Not in the plan.'} A planned concept with nothing made yet shows as Planned; once a brief exists the status follows the records.</p>
                <input type="hidden" name="planned" value={planned ? '' : '1'} />
                <div><button type="submit" className={BUTTON_SMALL}>{planned ? 'Remove from the plan' : 'Mark as planned'}</button></div>
              </form>

              <form action={setManualStatus} className="flex flex-col gap-2 rounded border border-[var(--color-line)] p-3">
                {hidden}
                <h4 className="text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">Set a status by hand</h4>
                <p className="text-xs text-[var(--color-muted)]">Only when the linked records cannot show the truth, for example work done outside this system. It overrules the derived status until cleared.</p>
                <div className={GRID2}>
                  <Field label="Operational">
                    <select name="manual_operational" defaultValue={override?.manual_operational ?? ''} className={INPUT}>
                      <option value="">Derived from records</option>
                      {OPERATIONAL.map((s) => <option key={s} value={s}>{OPERATIONAL_LABELS[s]}</option>)}
                    </select>
                  </Field>
                  <Field label="Evidence">
                    <select name="manual_evidence" defaultValue={override?.manual_evidence ?? ''} className={INPUT}>
                      <option value="">Derived from records</option>
                      {EVIDENCE.map((s) => <option key={s} value={s}>{EVIDENCE_LABELS[s]}</option>)}
                    </select>
                  </Field>
                </div>
                <Field label="Reason (required)">
                  <input name="reason" defaultValue={override?.manual_reason ?? ''} className={INPUT} />
                </Field>
                <div className="flex flex-wrap gap-2">
                  <button type="submit" className={BUTTON_SMALL}>Set by hand</button>
                  {override?.manual_operational || override?.manual_evidence ? <button type="submit" name="clear" value="1" className={BUTTON_SMALL}>Clear manual status</button> : null}
                </div>
              </form>
            </div>

            <form action={saveWording} className="flex flex-col gap-2 rounded border border-[var(--color-line)] p-3 lg:col-span-2">
              {hidden}
              <h4 className="text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">Client wording</h4>
              <p className="text-xs text-[var(--color-muted)]">Used in this client&apos;s briefs in place of the master text. Leave a field empty to use the master. The master concept is never changed from here.</p>
              <div className={GRID2}>
                {config.map((f) => (
                  <Field key={f.key} label={f.label} hint={f.master ? `Master: ${f.master.length > 160 ? `${f.master.slice(0, 160)}…` : f.master}` : 'The master has no text for this.'}>
                    <textarea name={`w_${f.key}`} defaultValue={override?.fields?.[f.key] ?? ''} className={TEXTAREA} />
                  </Field>
                ))}
              </div>
              <div><button type="submit" className={BUTTON_SMALL}>Save client wording</button></div>
            </form>
          </div>
        </details>
      ) : null}
    </div>
  )
}

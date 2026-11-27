import Link from 'next/link'
import { notFound } from 'next/navigation'
import { BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, CODE, Caveat, Fact, Field, GRID2, GRID4, INPUT, LINK, Notice, PageHeader, Panel, ReviewTag, SourceTag, StatusTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag, fmtDate } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { scanCopy } from '@/lib/marketing/brief'
import { hrefFor } from '@/lib/marketing/links'
import { list, must } from '@/lib/marketing/service'
import { AWARENESS, FORMATS, type Angle, type Client, type ClientTreatment, type Concept, type Research, type Treatment } from '@/lib/marketing/types'
import { createConceptFromResearch, saveAnalysis, saveResearch, setResearchStatus } from '../actions'
import { compareConceptDraft, type ConceptDraft } from '../concept'
import { ANALYSIS_FIELDS, MARKETS, PLATFORMS, RESEARCH_KINDS, copiedFromSource } from '../fields'

export const dynamic = 'force-dynamic'

interface Query {
  preview?: string; c_angle?: string; c_title?: string; c_idea?: string; c_visual?: string; c_hook?: string; c_awareness?: string; c_format?: string
  c_rationale?: string; c_client_treatment?: string; c_hypothesis?: string; error?: string; ok?: string
}

const VERDICT: Record<string, [string, 'good' | 'wait' | 'stop']> = { distinct: ['Distinct', 'good'], variation: ['Variation of an existing concept', 'wait'], duplicate: ['Duplicate of an existing concept', 'stop'] }
const STEP = 'rounded border border-[var(--color-line)] p-3'
const STEP_TITLE = 'mb-2 text-sm font-medium'

/**
 * One research record: what was seen, what a person made of it, and - when the
 * insight is worth it - the route from there to a concept of our own. The
 * route is deliberately long. Its steps exist so that what arrives in the
 * playbook is an idea the team wrote, held for review, and traceable to here.
 */
export default async function ResearchRecordPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Query> }) {
  const { id } = await params
  const q = await searchParams
  const { db, can } = await requireMarketing()
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()
  const research = (await must(db.from('mkt_research').select('*').eq('id', id).maybeSingle(), 'research')) as unknown as Research | null
  if (!research) notFound()

  const [treatments, playbooks, angles, cts, clients, concept] = await Promise.all([
    list<Treatment>(db.from('mkt_treatments').select('*').order('sort'), 'treatments'),
    list<{ id: string; treatment_id: string }>(db.from('mkt_playbooks').select('id, treatment_id').neq('status', 'archived'), 'playbooks'),
    list<Angle>(db.from('mkt_angles').select('*').eq('archived', false).order('priority'), 'angles'),
    list<ClientTreatment>(db.from('mkt_client_treatments').select('*').neq('status', 'archived'), 'client treatments'),
    list<Pick<Client, 'id' | 'name' | 'code'>>(db.from('mkt_clients').select('id, name, code').neq('status', 'archived').order('name'), 'clients'),
    research.concept_id ? (must(db.from('mkt_concepts').select('*').eq('id', research.concept_id).maybeSingle(), 'concept') as unknown as Promise<Concept | null>) : Promise.resolve(null),
  ])
  const treatmentOf = new Map(treatments.map((t) => [t.id, t]))
  const playbookTreatment = new Map(playbooks.map((p) => [p.id, treatmentOf.get(p.treatment_id)]))
  const treatment = research.treatment_id ? treatmentOf.get(research.treatment_id) : undefined
  const here = `/marketing/research/${research.id}`
  const canWrite = can('write')
  const analysis = research.analysis ?? {}
  const analysed = ANALYSIS_FIELDS.some(([key]) => analysis[key])
  const open = canWrite && !research.concept_id && research.status !== 'archived'

  // The concept form's values travel in the address, so the preview is a page like any other and "back" keeps what was typed.
  const level = Number(q.c_awareness)
  const draft: ConceptDraft = {
    angleId: q.c_angle ?? '', title: (q.c_title ?? '').trim(), idea: (q.c_idea ?? '').trim(), visual: (q.c_visual ?? '').trim(), hook: (q.c_hook ?? '').trim(),
    awareness: Number.isInteger(level) && level >= 1 && level <= 5 ? level : null, format: q.c_format && FORMATS[q.c_format] ? q.c_format : null, rationale: (q.c_rationale ?? '').trim(),
  }
  const experimentCt = cts.find((c) => c.id === q.c_client_treatment)
  const hypothesis = (q.c_hypothesis ?? '').trim()
  const angle = angles.find((a) => a.id === draft.angleId)
  const missing = [
    !angle && 'a playbook and angle', !draft.title && 'a title', !draft.idea && 'the idea', !draft.visual && 'a visual direction', !draft.hook && 'a hook',
    draft.rationale.length < 20 && 'the rationale (a sentence or two)',
    experimentCt && angle && experimentCt.playbook_id !== angle.playbook_id && 'a client that has this treatment (or no experiment)',
    experimentCt && !hypothesis && 'a hypothesis for the experiment draft',
  ].filter((x): x is string => Boolean(x))
  const previewing = open && q.preview === '1' && !missing.length && Boolean(angle)
  const check = previewing ? await compareConceptDraft(db, angle!, draft) : null
  const copied = previewing ? copiedFromSource(draft, research) : []
  const flags = previewing ? scanCopy([draft.hook, draft.idea].join('\n')) : []
  const editParams = new URLSearchParams()
  for (const [key, value] of Object.entries(q)) if (key.startsWith('c_') && value) editParams.set(key, value)
  const editHref = `${here}?${editParams}#concept`
  const clientOf = new Map(clients.map((c) => [c.id, c]))
  const anglesByPlaybook = playbooks
    .map((p) => ({ treatment: playbookTreatment.get(p.id), angles: angles.filter((a) => a.playbook_id === p.id) }))
    .filter((g) => g.treatment && g.angles.length)
    .sort((a, b) => (a.treatment!.sort - b.treatment!.sort))

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={research.advertiser || research.headline || RESEARCH_KINDS[research.kind]}
        crumbs={[['Marketing OS', '/marketing'], ['Research', '/marketing/research']]}
        lead={<span className="flex flex-wrap items-center gap-2"><Tag>{RESEARCH_KINDS[research.kind] ?? research.kind}</Tag><StatusTag status={research.status} /><SourceTag source={research.source} /><span>saved {fmtDate(research.created_at)}</span></span>}
        actions={canWrite ? (
          <>
            {research.status === 'unreviewed' ? <form action={setResearchStatus}><input type="hidden" name="id" value={research.id} /><input type="hidden" name="status" value="reviewed" /><button type="submit" className={BUTTON_PRIMARY}>Mark reviewed</button></form> : null}
            {research.status === 'reviewed' ? <form action={setResearchStatus}><input type="hidden" name="id" value={research.id} /><input type="hidden" name="status" value="unreviewed" /><button type="submit" className={BUTTON}>Back to unreviewed</button></form> : null}
            {research.status === 'archived'
              ? <form action={setResearchStatus}><input type="hidden" name="id" value={research.id} /><input type="hidden" name="status" value="reviewed" /><button type="submit" className={BUTTON}>Restore</button></form>
              : <form action={setResearchStatus}><input type="hidden" name="id" value={research.id} /><input type="hidden" name="status" value="archived" /><button type="submit" className={`${BUTTON_DANGER} px-3 py-1.5 text-sm`}>Archive</button></form>}
          </>
        ) : undefined}
      />
      <Notice error={q.error} ok={q.ok} />
      <Caveat>{research.limitations || 'How long an advertisement has run says nothing about whether it is profitable.'} We see neither the advertiser&apos;s spend nor its results; this record is not a &ldquo;proven winner&rdquo;.</Caveat>

      {analysis.evidence_source || analysis.verification || analysis.related_angles ? (
        <Panel title="Where this record comes from" note="Recorded when the record was loaded. Observation is not endorsement.">
          <dl className={`${GRID2} p-4`}>
            <Fact label="Evidence source">{analysis.evidence_source}</Fact>
            <Fact label="Verification status">{analysis.verification}</Fact>
            <Fact label="Observed on">{analysis.observed_on}</Fact>
            <Fact label="Related master angles">{analysis.related_angles ? `${analysis.related_angles}. A cross-reference for browsing: it does not say the angle works, and it selects nothing.` : null}</Fact>
          </dl>
        </Panel>
      ) : null}

      <Panel title="What was seen">
        <dl className={GRID4}>
          <Fact label="Advertiser">{research.advertiser}</Fact>
          <Fact label="Country">{research.country}</Fact>
          <Fact label="Treatment">{treatment ? <Link href={hrefFor('playbook', treatment.id, treatment.code)} className={LINK}>{treatment.name}</Link> : null}</Fact>
          <Fact label="Platform">{research.platform}</Fact>
          <Fact label="First seen">{research.first_seen ? fmtDate(research.first_seen) : null}</Fact>
          <Fact label="Last seen">{research.last_seen ? fmtDate(research.last_seen) : null}</Fact>
          <Fact label="Running when last seen">{research.active === null ? 'Not known' : research.active ? 'Yes' : 'No'}</Fact>
          <Fact label="External ad id">{research.external_ad_id}</Fact>
          <Fact label="Format">{research.format ? FORMATS[research.format]?.label ?? research.format : null}</Fact>
          <Fact label="Call to action">{research.cta}</Fact>
          <div className="col-span-2"><Fact label="Source">{research.source_url ? <a href={research.source_url} target="_blank" rel="noopener noreferrer nofollow" className={`${LINK} break-all`}>{research.source_url}</a> : null}</Fact></div>
          <div className="col-span-2"><Fact label="Headline">{research.headline}</Fact></div>
          <div className="col-span-2"><Fact label="Landing page">{research.landing_url ? <a href={research.landing_url} target="_blank" rel="noopener noreferrer nofollow" className={`${LINK} break-all`}>{research.landing_url}</a> : null}</Fact></div>
          <div className="col-span-2 lg:col-span-4"><Fact label="Copy, as it appeared (reference only; never reused)">{research.copy}</Fact></div>
          <div className="col-span-2"><Fact label="Offer">{research.offer}</Fact></div>
          <div className="col-span-2"><Fact label="Notes">{research.notes}</Fact></div>
          <div className="col-span-2"><Fact label="Angle, as we read it">{research.angle_note}</Fact></div>
          <div className="col-span-2"><Fact label="Persona, as we read it">{research.persona_note}</Fact></div>
          <div className="col-span-2"><Fact label="Visual">{research.visual_note}</Fact></div>
          <Fact label="Awareness level it assumes">{research.awareness ? `${research.awareness}. ${AWARENESS[research.awareness]}` : null}</Fact>
        </dl>
      </Panel>

      {canWrite ? (
        <details id="edit" className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">Edit the record</summary>
          <form action={saveResearch} className="flex flex-col gap-3 border-t border-[var(--color-line)] p-4">
            <input type="hidden" name="id" value={research.id} />
            <div className={GRID2}>
              <Field label="Kind"><select name="kind" defaultValue={research.kind} className={INPUT}>{Object.entries(RESEARCH_KINDS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
              <Field label="Advertiser"><input name="advertiser" maxLength={200} defaultValue={research.advertiser ?? ''} className={INPUT} /></Field>
              <Field label="Country"><input name="country" list="record-markets" maxLength={60} defaultValue={research.country ?? ''} className={INPUT} /></Field>
              <Field label="Treatment">
                <select name="treatment_id" defaultValue={research.treatment_id ?? ''} className={INPUT}><option value="">Not specific to one</option>{treatments.filter((t) => !t.archived || t.id === research.treatment_id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
              </Field>
              <Field label="Platform"><input name="platform" list="record-platforms" maxLength={40} defaultValue={research.platform ?? ''} className={INPUT} /></Field>
              <Field label="External ad id"><input name="external_ad_id" maxLength={120} defaultValue={research.external_ad_id ?? ''} className={INPUT} /></Field>
              <Field label="Source link" wide><input name="source_url" type="url" defaultValue={research.source_url ?? ''} className={INPUT} /></Field>
              <Field label="First seen"><input name="first_seen" type="date" defaultValue={research.first_seen ?? ''} className={INPUT} /></Field>
              <Field label="Last seen"><input name="last_seen" type="date" defaultValue={research.last_seen ?? ''} className={INPUT} /></Field>
              <Field label="Still running when last seen">
                <select name="active" defaultValue={research.active === null ? '' : research.active ? 'yes' : 'no'} className={INPUT}><option value="">Not known</option><option value="yes">Yes</option><option value="no">No</option></select>
              </Field>
              <Field label="Format"><input name="format" maxLength={80} defaultValue={research.format ?? ''} className={INPUT} /></Field>
              <Field label="Headline"><input name="headline" maxLength={300} defaultValue={research.headline ?? ''} className={INPUT} /></Field>
              <Field label="Call to action"><input name="cta" maxLength={120} defaultValue={research.cta ?? ''} className={INPUT} /></Field>
              <Field label="Copy" wide><textarea name="copy" rows={4} defaultValue={research.copy ?? ''} className={TEXTAREA} /></Field>
              <Field label="Offer" wide><input name="offer" maxLength={300} defaultValue={research.offer ?? ''} className={INPUT} /></Field>
              <Field label="Landing page" wide><input name="landing_url" type="url" defaultValue={research.landing_url ?? ''} className={INPUT} /></Field>
              <Field label="Notes" wide><textarea name="notes" rows={3} defaultValue={research.notes ?? ''} className={TEXTAREA} /></Field>
              <Field label="Angle, as we read it" wide><textarea name="angle_note" rows={2} defaultValue={research.angle_note ?? ''} className={TEXTAREA} /></Field>
              <Field label="Persona, as we read it" wide><textarea name="persona_note" rows={2} defaultValue={research.persona_note ?? ''} className={TEXTAREA} /></Field>
              <Field label="Visual" wide hint="What the creative shows and how. A description, not a file: competitor creatives are not stored."><textarea name="visual_note" rows={2} defaultValue={research.visual_note ?? ''} className={TEXTAREA} /></Field>
              <Field label="Awareness level it assumes">
                <select name="awareness" defaultValue={research.awareness ?? ''} className={INPUT}><option value="">Not judged</option>{Object.entries(AWARENESS).map(([n, label]) => <option key={n} value={n}>{n}. {label}</option>)}</select>
              </Field>
            </div>
            <datalist id="record-markets">{MARKETS.map((m) => <option key={m} value={m} />)}</datalist>
            <datalist id="record-platforms">{PLATFORMS.map((p) => <option key={p} value={p} />)}</datalist>
            <div><button type="submit" className={BUTTON_PRIMARY}>Save</button></div>
          </form>
        </details>
      ) : null}

      <Panel id="analysis" title="Analysis" note={analysed ? `A reading by ${analysis.by === 'person' ? 'a person' : analysis.by || 'an unrecorded author'}. An interpretation, not a measurement.` : 'Not written yet. A person fills this in.'}>
        {canWrite ? (
          <form action={saveAnalysis} className="flex flex-col gap-3">
            <input type="hidden" name="id" value={research.id} />
            <div className={GRID2}>
              {ANALYSIS_FIELDS.map(([key, label, hint]) => (
                <Field key={key} label={label} hint={hint || undefined} wide={key === 'strategic_idea' || key === 'relevance'}>
                  <textarea name={`a_${key}`} rows={key === 'strategic_idea' || key === 'relevance' ? 3 : 2} defaultValue={analysis[key] ?? ''} className={TEXTAREA} />
                </Field>
              ))}
              <Field label="Limitations" wide hint="What this record cannot tell us. Shown at the top of this page."><textarea name="limitations" rows={2} defaultValue={research.limitations} className={TEXTAREA} /></Field>
            </div>
            <div><button type="submit" className={BUTTON}>Save the analysis</button></div>
          </form>
        ) : (
          <dl className={GRID2}>{ANALYSIS_FIELDS.map(([key, label]) => <Fact key={key} label={label}>{analysis[key]}</Fact>)}</dl>
        )}
      </Panel>

      <Panel id="concept" title="Turn into a concept" note="Inspired by the underlying insight, never copying the competitor's creative or copy.">
        {concept ? (
          <div className="flex flex-col gap-2 text-sm">
            <p className="flex flex-wrap items-center gap-2">
              <span>Related concept:</span>
              <Link href={hrefFor('concept', concept.id, concept.code)} className={LINK}><span className={CODE}>{concept.code}</span> {concept.title}</Link>
              <ReviewTag state={concept.review_state} />
              {concept.archived ? <Tag>Archived</Tag> : null}
            </p>
            {analysis.concept_rationale ? <Fact label="Rationale recorded when it was made">{analysis.concept_rationale}</Fact> : null}
            <p className="text-xs text-[var(--color-muted)]">A concept made from research is untested, like any other new concept. It enters a published playbook version only when someone reviews and publishes it.</p>
          </div>
        ) : research.concept_id ? (
          <p className="text-sm text-[var(--color-muted)]">A concept was made from this record and has since been removed.</p>
        ) : !open ? (
          <p className="text-sm text-[var(--color-muted)]">{research.status === 'archived' ? 'This record is archived. Restore it to work from it.' : 'Your role can read research but not create concepts.'}</p>
        ) : previewing && check ? (
          <div className="flex flex-col gap-4">
            <p className="text-sm font-medium">Step 9 of 10 — check before saving. Nothing has been created yet.</p>
            <dl className={GRID2}>
              <Fact label="Playbook and angle">{playbookTreatment.get(angle!.playbook_id)?.name} · {angle!.code} — {angle!.title}</Fact>
              <Fact label="Title">{draft.title}</Fact>
              <Fact label="Idea">{draft.idea}</Fact>
              <Fact label="Visual direction">{draft.visual}</Fact>
              <Fact label="Hook">{draft.hook}</Fact>
              <Fact label="Awareness and format">{[draft.awareness ? `${draft.awareness}. ${AWARENESS[draft.awareness]}` : 'Awareness from the angle', draft.format ? FORMATS[draft.format].label : 'No format'].join(' · ')}</Fact>
              <Fact label="Rationale">{draft.rationale}</Fact>
              <Fact label="Experiment draft">{experimentCt ? `${clientOf.get(experimentCt.client_id)?.name ?? 'Client'} — observational, status draft. Hypothesis: ${hypothesis}` : 'None'}</Fact>
            </dl>

            <div className="rounded border border-[var(--color-line)] p-3">
              <h3 className="flex flex-wrap items-center gap-2 text-sm font-medium">Against the source advertisement {copied.length ? <Tag tone="stop">Too close</Tag> : <Tag tone="good">No repeated wording found</Tag>}</h3>
              <p className="mt-1 text-sm">
                {copied.length
                  ? `This cannot be saved as it stands: ${copied.join('; ')}. Keep the insight and write the concept in your own words and your own picture.`
                  : 'A word-overlap comparison with the saved copy, headline and visual note found no repetition. It cannot see an image, and it is no substitute for your own judgement that this is original work.'}
              </p>
            </div>

            <div className="rounded border border-[var(--color-line)] p-3">
              <h3 className="flex flex-wrap items-center gap-2 text-sm font-medium">Diversity against this playbook&apos;s concepts <Tag tone={VERDICT[check.verdict][1]}>{VERDICT[check.verdict][0]}</Tag></h3>
              <p className="mt-1 text-sm">{check.summary}</p>
              {check.findings.length ? (
                <div className={`${TABLE_WRAP} mt-2`}>
                  <table className={TABLE}>
                    <thead><tr><th className={TH}>Existing concept</th><th className={TH}>Same</th><th className={TH}>Different</th><th className={TH}>Same, of compared</th></tr></thead>
                    <tbody>
                      {check.findings.map((f) => (
                        <tr key={f.againstId ?? f.against}>
                          <td className={TD}>{f.against}</td><td className={TD}>{f.same.join(', ') || '—'}</td><td className={TD}>{f.different.join(', ') || '—'}</td>
                          <td className={`${TD} tabular-nums`}>{f.same.length + f.different.length ? `${f.same.length} of ${f.same.length + f.different.length}` : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              <p className="mt-2 text-xs text-[var(--color-muted)]">An internal heuristic over the idea, hook, visual and awareness level. It says nothing about how Meta&apos;s systems group creatives, and it does not stop you saving.</p>
            </div>
            {flags.length ? <Caveat>Wording worth a second look: {flags.join('; ')}. A flag is a prompt to check, not a finding of fault.</Caveat> : null}

            <div className="flex flex-wrap items-center gap-3">
              {!copied.length ? (
                <form action={createConceptFromResearch}>
                  <input type="hidden" name="id" value={research.id} />
                  <input type="hidden" name="back" value={editHref} />
                  {[...editParams.entries()].map(([key, value]) => <input key={key} type="hidden" name={key} value={value} />)}
                  <button type="submit" className={BUTTON_PRIMARY}>Step 10 — create the concept{experimentCt ? ' and the experiment draft' : ''}</button>
                </form>
              ) : null}
              <Link href={editHref} className={BUTTON}>Change the wording</Link>
            </div>
            <p className="text-xs text-[var(--color-muted)]">Created as a master concept from research, held for review, with one hook. This record is marked used and linked to it, and the rationale is written to the activity log with this record&apos;s id.</p>
          </div>
        ) : (
          <form method="get" action={here} className="flex flex-col gap-3">
            <input type="hidden" name="preview" value="1" />
            {q.preview === '1' && missing.length ? <p role="alert" className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">Before the preview, this still needs: {missing.join('; ')}.</p> : null}
            <ol className="flex list-none flex-col gap-3">
              <li className={STEP}>
                <p className={STEP_TITLE}>1. Confirm the source</p>
                <p className="text-sm text-[var(--color-muted)]">This record is public material that was saved by hand or came from an official export. {research.source_url ? 'Its source link is on file.' : 'It has no source link: add one above if there is one.'}</p>
              </li>
              <li className={STEP}>
                <p className={STEP_TITLE}>2. Read it for the insight, not the execution</p>
                <p className="text-sm text-[var(--color-muted)]">{analysed ? 'The analysis above is written.' : 'The analysis above is empty. Write the strategic idea first: a concept made without it tends to be a copy.'}</p>
              </li>
              <li className={STEP}>
                <label className="flex flex-col gap-1">
                  <span className={STEP_TITLE}>3 and 4. Choose the treatment playbook, and the angle within it</span>
                  <select name="c_angle" required defaultValue={draft.angleId} className={INPUT}>
                    <option value="">Choose an angle</option>
                    {anglesByPlaybook.map((g) => (
                      <optgroup key={g.treatment!.id} label={g.treatment!.name}>{g.angles.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.title}</option>)}</optgroup>
                    ))}
                  </select>
                  <span className="text-[11px] leading-4 text-[var(--color-muted)]">The angle is the strategic reason; the concept you write below is one creative idea expressing it. If no angle fits, the insight may be a new angle: add it in the playbook first.</span>
                </label>
              </li>
              <li className={STEP}>
                <p className={STEP_TITLE}>5. Write an original concept</p>
                <div className={GRID2}>
                  <Field label="Title"><input name="c_title" required maxLength={200} defaultValue={draft.title} className={INPUT} /></Field>
                  <Field label="Awareness level">
                    <select name="c_awareness" defaultValue={draft.awareness ?? ''} className={INPUT}><option value="">As the angle</option>{Object.entries(AWARENESS).map(([n, label]) => <option key={n} value={n}>{n}. {label}</option>)}</select>
                  </Field>
                  <Field label="The idea" wide hint="Your own idea, built on the insight. Do not paraphrase the competitor's advertisement."><textarea name="c_idea" required rows={4} defaultValue={draft.idea} className={TEXTAREA} /></Field>
                </div>
              </li>
              <li className={STEP}>
                <p className={STEP_TITLE}>6. Write an original visual direction</p>
                <div className={GRID2}>
                  <Field label="Visual" wide hint="A different picture from the one you saw."><textarea name="c_visual" required rows={3} defaultValue={draft.visual} className={TEXTAREA} /></Field>
                  <Field label="Format (optional)">
                    <select name="c_format" defaultValue={draft.format ?? ''} className={INPUT}><option value="">Not decided</option>{Object.entries(FORMATS).map(([key, f]) => <option key={key} value={key}>{f.label}</option>)}</select>
                  </Field>
                </div>
              </li>
              <li className={STEP}>
                <Field label="7. Write an original hook" hint="Natural Bulgarian, your own wording. Not a translation of theirs."><input name="c_hook" required lang="bg" maxLength={300} defaultValue={draft.hook} className={INPUT} /></Field>
              </li>
              <li className={STEP}>
                <Field label="8. Record the rationale" hint="Which insight from this record the concept uses, and what makes the concept your own. Kept on this record and in the activity log."><textarea name="c_rationale" required minLength={20} rows={3} defaultValue={draft.rationale} className={TEXTAREA} /></Field>
              </li>
              <li className={STEP}>
                <p className={STEP_TITLE}>9. Preview</p>
                <p className="mb-3 text-sm text-[var(--color-muted)]">The next page compares what you wrote with the source advertisement and with the playbook&apos;s existing concepts, before anything is saved.</p>
                <p className={STEP_TITLE}>10. Save, and optionally draft an experiment</p>
                <div className={GRID2}>
                  <Field label="Draft an experiment for (optional)" hint="Must be a client that has the treatment chosen in step 3.">
                    <select name="c_client_treatment" defaultValue={q.c_client_treatment ?? ''} className={INPUT}>
                      <option value="">No experiment</option>
                      {cts.filter((c) => c.playbook_id && clientOf.has(c.client_id)).map((c) => <option key={c.id} value={c.id}>{clientOf.get(c.client_id)!.name} — {treatmentOf.get(c.treatment_id)?.name ?? 'treatment'}</option>)}
                    </select>
                  </Field>
                  <Field label="Hypothesis" hint="Needed only with an experiment. Created as a draft, observational, category concept."><textarea name="c_hypothesis" rows={2} defaultValue={hypothesis} className={TEXTAREA} /></Field>
                </div>
              </li>
            </ol>
            <div><button type="submit" className={BUTTON_PRIMARY}>Preview before saving</button></div>
          </form>
        )}
      </Panel>
    </div>
  )
}

'use client'

import Link from 'next/link'
import { useState } from 'react'
import { createBriefAction } from '@/app/marketing/studio/actions'
import { diversity, scanCopy, type DiversitySubject } from '@/lib/marketing/brief'
import { APPLICABILITY_LABELS, AWARENESS, FORMATS, type Applicability } from '@/lib/marketing/types'

/**
 * The brief builder: a chain of choices where each narrows the next, which is
 * the one thing on this screen a plain form cannot do. It holds no data of its
 * own - the whole option tree arrives as props from the server page - and it
 * writes nothing: submitting posts the choices to `createBriefAction`, which
 * checks every one of them again.
 *
 * The diversity check runs here, as the person chooses, so they see it before
 * they commit. It is advice. Nothing is blocked by it.
 */

export interface BuilderItem { code: string; title: string; body: string }
export interface BuilderConcept {
  id: string; code: string; title: string; idea: string; visual: string; cta: string | null; headline: string | null
  formats: string[]; awareness: number[]; personas: string[]; motivations: string[]; objections: string[]
  /** Null for the master library; a client's id for a concept that client's work produced. */
  clientId: string | null
  needsReview: boolean
  angleIds: string[]
  hooks: { id: string; shortCode: string; text: string }[]
}
export interface BuilderPlaybook {
  treatmentCode: string
  angles: { id: string; code: string; title: string; motivation: string }[]
  concepts: BuilderConcept[]
  items: Record<'persona' | 'motivation' | 'objection' | 'visual_direction', BuilderItem[]>
}
export interface BuilderTreatment {
  /** The client treatment's id. */
  id: string
  treatmentId: string
  code: string
  name: string
  playbookId: string | null
  playbookVersion: number
  /** By concept id, computed on the server from the client's verified facts and overrides. */
  applicability: Record<string, { status: Applicability; reason: string | null; decidedBy: 'person' | 'rule' }>
}
export interface BuilderClient {
  id: string; code: string; name: string
  treatments: BuilderTreatment[]
  offers: { id: string; title: string; status: string; version: number; treatmentId: string | null }[]
  /** This client's existing briefs, as the diversity check reads them. */
  existing: DiversitySubject[]
}
export interface BuilderProps {
  clients: BuilderClient[]
  playbooks: Record<string, BuilderPlaybook>
  initial: { clientId?: string; treatmentId?: string; angleId?: string; conceptId?: string }
  /** Whether the person may approve. Only they may write a brief for a held concept, and only by saying they know. */
  canApprove?: boolean
}

const INPUT = 'w-full rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--color-accent)] disabled:opacity-60'
const LABEL = 'text-xs font-medium text-[var(--color-muted)]'
const HINT = 'text-[11px] leading-4 text-[var(--color-muted)]'

const VERDICT: Record<string, [string, string]> = {
  distinct: ['Distinct', 'border-emerald-300 bg-emerald-50 text-emerald-900'],
  variation: ['Variation of an existing idea', 'border-amber-300 bg-amber-50 text-amber-900'],
  duplicate: ['Duplicate', 'border-red-300 bg-red-50 text-red-900'],
}

/** What a concept suggests for the fields below it. Chosen once, when the concept is chosen; the person may change any of it. */
function suggestions(concept: BuilderConcept | undefined, playbook: BuilderPlaybook | undefined) {
  const first = (kind: 'persona' | 'motivation' | 'objection', codes: string[]) => codes.find((c) => playbook?.items[kind].some((i) => i.code === c)) ?? ''
  return {
    persona: concept ? first('persona', concept.personas) : '',
    motivation: concept ? first('motivation', concept.motivations) : '',
    objection: concept ? first('objection', concept.objections) : '',
    awareness: concept?.awareness[0] ? String(concept.awareness[0]) : '',
    cta: concept?.cta ?? '',
    format: concept?.formats.find((f) => FORMATS[f]) ?? Object.keys(FORMATS)[0],
    hookId: concept?.hooks[0]?.id ?? '',
  }
}

export function StudioBuilder({ clients, playbooks, initial, canApprove = false }: BuilderProps) {
  const start = (() => {
    const client = clients.find((c) => c.id === initial.clientId) ?? (clients.length === 1 ? clients[0] : undefined)
    const treatment = client?.treatments.find((t) => t.id === initial.treatmentId) ?? (client?.treatments.length === 1 ? client.treatments[0] : undefined)
    const playbook = treatment?.playbookId ? playbooks[treatment.playbookId] : undefined
    const concept = playbook?.concepts.find((c) => c.id === initial.conceptId && (!c.clientId || c.clientId === client?.id))
    const angleId = concept ? (concept.angleIds.includes(initial.angleId ?? '') ? initial.angleId! : concept.angleIds[0] ?? '') : (playbook?.angles.some((a) => a.id === initial.angleId) ? initial.angleId! : '')
    return { clientId: client?.id ?? '', treatmentId: treatment?.id ?? '', angleId, conceptId: concept?.id ?? '', ...suggestions(concept, playbook) }
  })()

  const [clientId, setClientId] = useState(start.clientId)
  const [treatmentId, setTreatmentId] = useState(start.treatmentId)
  const [angleId, setAngleId] = useState(start.angleId)
  const [conceptId, setConceptId] = useState(start.conceptId)
  const [persona, setPersona] = useState(start.persona)
  const [motivation, setMotivation] = useState(start.motivation)
  const [objection, setObjection] = useState(start.objection)
  const [awareness, setAwareness] = useState(start.awareness)
  const [offerId, setOfferId] = useState('')
  const [hookId, setHookId] = useState(start.hookId)
  const [hookText, setHookText] = useState('')
  const [cta, setCta] = useState(start.cta)
  const [format, setFormat] = useState(start.format)
  const [visualCode, setVisualCode] = useState('')
  const [visualDirection, setVisualDirection] = useState('')
  const [objective, setObjective] = useState('Qualified consultation enquiries')

  const client = clients.find((c) => c.id === clientId)
  const treatment = client?.treatments.find((t) => t.id === treatmentId)
  const playbook = treatment?.playbookId ? playbooks[treatment.playbookId] : undefined
  const concepts = (playbook?.concepts ?? []).filter((c) => (!c.clientId || c.clientId === clientId) && (!angleId || c.angleIds.includes(angleId)))
  const concept = playbook?.concepts.find((c) => c.id === conceptId)
  const angle = playbook?.angles.find((a) => a.id === angleId)
  const applies = concept && treatment ? treatment.applicability[concept.id] : undefined
  const offers = (client?.offers ?? []).filter((o) => !o.treatmentId || o.treatmentId === treatment?.treatmentId)
  const offer = offers.find((o) => o.id === offerId && o.status === 'approved')
  const hook = hookText.trim() || concept?.hooks.find((h) => h.id === hookId)?.text || ''

  const applyConcept = (next: BuilderConcept | undefined, pb: BuilderPlaybook | undefined) => {
    const s = suggestions(next, pb)
    setPersona(s.persona); setMotivation(s.motivation); setObjection(s.objection); setAwareness(s.awareness)
    setCta(s.cta); setFormat(s.format); setHookId(s.hookId); setHookText('')
  }
  const chooseClient = (value: string) => {
    const next = clients.find((c) => c.id === value)
    const only = next?.treatments.length === 1 ? next.treatments[0] : undefined
    setClientId(value); setTreatmentId(only?.id ?? ''); setAngleId(''); setConceptId(''); setOfferId(''); setVisualCode(''); setVisualDirection('')
    applyConcept(undefined, undefined)
  }
  const chooseTreatment = (value: string) => {
    setTreatmentId(value); setAngleId(''); setConceptId(''); setOfferId(''); setVisualCode(''); setVisualDirection('')
    applyConcept(undefined, undefined)
  }
  const chooseAngle = (value: string) => {
    setAngleId(value)
    if (concept && value && !concept.angleIds.includes(value)) { setConceptId(''); applyConcept(undefined, playbook) }
  }
  const chooseConcept = (value: string) => {
    const next = playbook?.concepts.find((c) => c.id === value)
    setConceptId(value)
    // A concept chosen without an angle brings its home angle with it, so the brief is always named after one.
    if (next && !angleId && next.angleIds[0]) setAngleId(next.angleIds[0])
    applyConcept(next, playbook)
  }
  const chooseVisual = (code: string) => {
    const item = playbook?.items.visual_direction.find((i) => i.code === code)
    setVisualCode(code)
    setVisualDirection(item ? [item.title, item.body].filter(Boolean).join('\n') : '')
  }

  // The same fields, read the same way, as `buildBrief` will write them - so what is compared is what would be saved.
  const motivationTitle = playbook?.items.motivation.find((i) => i.code === motivation)?.title ?? angle?.motivation ?? null
  const proposed: DiversitySubject | null = concept ? {
    label: 'This brief',
    motivation: motivationTitle,
    persona: playbook?.items.persona.find((i) => i.code === persona)?.title ?? null,
    awareness: awareness ? Number(awareness) : null,
    message: concept.headline || hook || null,
    offer: offer ? `${offer.title} (v${offer.version})` : null,
    hook: hook || null,
    visual: [visualDirection, concept.visual].filter(Boolean).join('\n') || null,
    format: FORMATS[format]?.label ?? null,
  } : null
  const check = proposed && client ? diversity(proposed, client.existing) : null
  const flags = scanCopy([hook, cta].join('\n'))
  const ready = Boolean(client && treatment && concept && FORMATS[format])
  const back = `/marketing/studio${client ? `?client=${client.code}${concept ? `&concept=${concept.id}` : ''}` : ''}#builder`

  if (!clients.length) {
    return (
      <p className="text-sm text-[var(--color-muted)]">
        A brief is written for a client. <Link href="/marketing/clients" className="underline underline-offset-4">Add a client</Link> and give it a treatment first.
      </p>
    )
  }

  return (
    <form action={createBriefAction} className="flex flex-col gap-5">
      <input type="hidden" name="back" value={back} />

      <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-medium">1. Who and what</legend>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Client</span>
          <select name="client_id" required value={clientId} onChange={(e) => chooseClient(e.target.value)} className={INPUT}>
            <option value="">Choose a client</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Treatment</span>
          <select name="client_treatment_id" required value={treatmentId} onChange={(e) => chooseTreatment(e.target.value)} disabled={!client} className={INPUT}>
            <option value="">{client ? (client.treatments.length ? 'Choose a treatment' : 'This client has no treatment yet') : 'Choose a client first'}</option>
            {client?.treatments.map((t) => <option key={t.id} value={t.id}>{t.name} — playbook v{t.playbookVersion}</option>)}
          </select>
          {client && !client.treatments.length ? (
            <span className={HINT}><Link href={`/marketing/clients/${client.code}`} className="underline underline-offset-4">Assign a treatment on the client page</Link>.</span>
          ) : null}
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Strategic angle</span>
          <select name="angle_id" value={angleId} onChange={(e) => chooseAngle(e.target.value)} disabled={!playbook} className={INPUT}>
            <option value="">{playbook ? 'Any angle' : 'Choose a treatment first'}</option>
            {playbook?.angles.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.title}</option>)}
          </select>
          {angle?.motivation ? <span className={HINT}>Motivation: {angle.motivation}</span> : null}
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Creative concept</span>
          <select name="concept_id" required value={conceptId} onChange={(e) => chooseConcept(e.target.value)} disabled={!playbook} className={INPUT}>
            <option value="">{playbook ? (concepts.length ? 'Choose a concept' : 'No concept for this angle yet') : 'Choose a treatment first'}</option>
            {concepts.map((c) => {
              const a = treatment?.applicability[c.id]
              return (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.title}{c.clientId ? ' (this client’s own)' : ''}{a && a.status !== 'applicable' ? ` · ${APPLICABILITY_LABELS[a.status].toLowerCase()}` : ''}
                </option>
              )
            })}
          </select>
          {playbook ? (
            <span className={HINT}>
              Not there? <Link href={`/marketing/playbooks/${playbook.treatmentCode}`} className="underline underline-offset-4">Create a new concept in the playbook</Link>, then come back.
            </span>
          ) : null}
        </label>
      </fieldset>

      {concept ? (
        <div className="rounded border border-[var(--color-line)] bg-[var(--color-page)] px-3 py-2.5 text-sm">
          <p className="font-medium">{concept.code} — {concept.title}</p>
          {concept.idea ? <p className="mt-1 whitespace-pre-wrap text-[var(--color-muted)]">{concept.idea}</p> : null}
          <p className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[var(--color-muted)]">Applicability for {client?.name}:</span>
            <span className={`rounded border px-1.5 py-0.5 text-[11px] ${applies && applies.status === 'requires_review' ? 'border-amber-300 bg-amber-50 text-amber-900' : applies && applies.status === 'not_applicable' ? 'border-red-300 bg-red-50 text-red-900' : 'border-[var(--color-line)] bg-[var(--color-panel)] text-[var(--color-muted)]'}`}>
              {APPLICABILITY_LABELS[applies?.status ?? 'applicable']}
            </span>
            {applies ? <span className="text-[var(--color-muted)]">{applies.decidedBy === 'person' ? 'decided by a person' : 'derived from the client’s verified facts'}</span> : null}
            {concept.needsReview ? <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-900">Starter — needs review</span> : null}
          </p>
          {applies && applies.status !== 'applicable' ? (
            <p role="alert" className={`mt-2 rounded border px-3 py-2 text-xs leading-5 ${applies.status === 'not_applicable' ? 'border-red-300 bg-red-50 text-red-900' : 'border-amber-300 bg-amber-50 text-amber-900'}`}>
              {applies.status === 'not_applicable'
                ? 'This concept is marked as not applicable to this client.'
                : 'This concept is held for review for this client.'}
              {applies.reason ? ` ${applies.reason}.` : ''} The concept is kept, and a brief for it is refused until this is settled on the client page.
              {canApprove
                ? ' As someone who may approve you can write it anyway: it is marked HELD and cannot be approved until the fact is verified or a person decides applicability with a reason.'
                : ' Someone who may approve can write it as a held brief.'}
            </p>
          ) : null}
          {applies && applies.status !== 'applicable' && canApprove ? (
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input type="checkbox" name="acknowledge_held" value="1" />
              I understand it is held
            </label>
          ) : null}
        </div>
      ) : null}

      <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2" disabled={!concept}>
        <legend className="mb-2 text-sm font-medium">2. Audience</legend>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Target persona</span>
          <select name="persona" value={persona} onChange={(e) => setPersona(e.target.value)} className={INPUT}>
            <option value="">Not specified</option>
            {playbook?.items.persona.map((i) => <option key={i.code} value={i.code}>{i.title}{concept?.personas.includes(i.code) ? ' · suggested by the concept' : ''}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Awareness level</span>
          <select name="awareness" value={awareness} onChange={(e) => setAwareness(e.target.value)} className={INPUT}>
            <option value="">Not specified</option>
            {Object.entries(AWARENESS).map(([n, label]) => <option key={n} value={n}>{n}. {label}{concept?.awareness.includes(Number(n)) ? ' · suggested by the concept' : ''}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Primary motivation</span>
          <select name="motivation" value={motivation} onChange={(e) => setMotivation(e.target.value)} className={INPUT}>
            <option value="">{angle?.motivation ? 'The angle’s motivation' : 'Not specified'}</option>
            {playbook?.items.motivation.map((i) => <option key={i.code} value={i.code}>{i.title}{concept?.motivations.includes(i.code) ? ' · suggested by the concept' : ''}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Primary objection</span>
          <select name="objection" value={objection} onChange={(e) => setObjection(e.target.value)} className={INPUT}>
            <option value="">Not specified</option>
            {playbook?.items.objection.map((i) => <option key={i.code} value={i.code}>{i.title}{concept?.objections.includes(i.code) ? ' · suggested by the concept' : ''}</option>)}
          </select>
        </label>
      </fieldset>

      <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2" disabled={!concept}>
        <legend className="mb-2 text-sm font-medium">3. Message</legend>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Offer</span>
          <select name="offer_id" value={offerId} onChange={(e) => setOfferId(e.target.value)} className={INPUT}>
            <option value="">No offer — the brief will say not to state price or a promotion</option>
            {offers.map((o) => (
              <option key={o.id} value={o.id} disabled={o.status !== 'approved'}>
                {o.title} (v{o.version}){o.status !== 'approved' ? ` — not approved (${o.status.replaceAll('_', ' ')})` : ''}
              </option>
            ))}
          </select>
          <span className={HINT}>
            Only an approved offer can be selected.
            {client ? <> Offers are written and approved on the <Link href={`/marketing/clients/${client.code}?tab=offers`} className="underline underline-offset-4">client page</Link>.</> : null}
          </span>
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Hook</span>
          <select name="hook_id" value={hookId} onChange={(e) => setHookId(e.target.value)} disabled={Boolean(hookText.trim())} className={INPUT}>
            <option value="">{concept?.hooks.length ? 'No existing hook' : 'This concept has no hooks yet'}</option>
            {concept?.hooks.map((h) => <option key={h.id} value={h.id}>{h.shortCode} — {h.text}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className={LABEL}>Or a custom hook</span>
          <input name="hook_text" value={hookText} onChange={(e) => setHookText(e.target.value)} lang="bg" maxLength={300} placeholder="Natural Bulgarian, exactly as it should appear" className={INPUT} />
          <span className={HINT}>Typed wording replaces the chosen hook for this brief only. To reuse it, add it to the concept in the playbook.</span>
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Call to action</span>
          <input name="cta" value={cta} onChange={(e) => setCta(e.target.value)} lang="bg" maxLength={120} className={INPUT} />
          <span className={HINT}>Prefilled from the concept.</span>
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Campaign objective</span>
          <input name="objective" value={objective} onChange={(e) => setObjective(e.target.value)} maxLength={200} className={INPUT} />
        </label>
      </fieldset>

      <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2" disabled={!concept}>
        <legend className="mb-2 text-sm font-medium">4. Execution</legend>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Format</span>
          <select name="format" required value={format} onChange={(e) => setFormat(e.target.value)} className={INPUT}>
            {Object.entries(FORMATS).map(([key, f]) => <option key={key} value={key}>{f.label}{concept?.formats.includes(key) ? ' · suggested by the concept' : ''}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Visual direction from the playbook</span>
          <select value={visualCode} onChange={(e) => chooseVisual(e.target.value)} className={INPUT}>
            <option value="">{playbook?.items.visual_direction.length ? 'None chosen' : 'The playbook has none yet'}</option>
            {playbook?.items.visual_direction.map((i) => <option key={i.code} value={i.code}>{i.title}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className={LABEL}>Visual direction</span>
          <textarea name="visual_direction" value={visualDirection} onChange={(e) => setVisualDirection(e.target.value)} rows={3} maxLength={2000} className={`${INPUT} min-h-20 leading-5`} />
          <span className={HINT}>Prefilled from the playbook choice; edit freely. The concept’s own visual is added to the brief automatically{concept?.visual ? `: “${concept.visual.slice(0, 160)}${concept.visual.length > 160 ? '…' : ''}”` : '.'}</span>
        </label>
      </fieldset>

      <div className="rounded border border-[var(--color-line)] px-3 py-2.5 text-xs leading-5 text-[var(--color-muted)]">
        Brand requirements, approved clinical claims and prohibited claims are not typed here and never need to be. The brief pulls them from
        {client ? <> <Link href={`/marketing/clients/${client.code}`} className="underline underline-offset-4">{client.name}’s</Link></> : ' the client’s'} effective configuration
        (the brand profile, the claims on file and any wording this client overrides on the concept) at the moment it is created, and pins the playbook and offer versions it was built from.
      </div>

      <section aria-live="polite" className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-line)] px-3 py-2">
          <h3 className="text-sm font-medium">Diversity check</h3>
          {check ? <span className={`rounded border px-1.5 py-0.5 text-[11px] ${VERDICT[check.verdict][1]}`}>{VERDICT[check.verdict][0]}</span> : null}
        </header>
        <div className="flex flex-col gap-2 px-3 py-2.5 text-sm">
          {!check ? (
            <p className="text-[var(--color-muted)]">Choose a concept to compare this brief with the client’s existing briefs.</p>
          ) : (
            <>
              <p>{check.summary}</p>
              {check.findings.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="text-left text-[var(--color-muted)]">
                        <th className="border-b border-[var(--color-line)] py-1.5 pr-3 font-medium">Existing brief</th>
                        <th className="border-b border-[var(--color-line)] py-1.5 pr-3 font-medium">Same</th>
                        <th className="border-b border-[var(--color-line)] py-1.5 pr-3 font-medium">Different</th>
                        <th className="border-b border-[var(--color-line)] py-1.5 font-medium" title="Dimensions that are the same, as a share of the dimensions both briefs have">Same, of compared</th>
                      </tr>
                    </thead>
                    <tbody>
                      {check.findings.map((f) => {
                        const total = f.same.length + f.different.length
                        return (
                          <tr key={f.againstId ?? f.against}>
                            <td className="border-b border-[var(--color-line)] py-1.5 pr-3 align-top">
                              {f.againstId ? <Link href={`/marketing/studio/${f.againstId}`} className="break-all font-mono text-[11px] underline underline-offset-4">{f.against}</Link> : f.against}
                            </td>
                            <td className="border-b border-[var(--color-line)] py-1.5 pr-3 align-top">{f.same.join(', ') || '—'}</td>
                            <td className="border-b border-[var(--color-line)] py-1.5 pr-3 align-top">{f.different.join(', ') || '—'}</td>
                            <td className="border-b border-[var(--color-line)] py-1.5 align-top tabular-nums">{total ? `${f.same.length} of ${total}` : '—'}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </>
          )}
          <p className="text-xs text-[var(--color-muted)]">
            An internal heuristic. It says nothing about how Meta&apos;s systems group creatives. It is advice: you can create the brief whatever it says.
          </p>
        </div>
      </section>

      {flags.length ? (
        <p className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
          Wording worth a second look in the hook or call to action: {flags.join('; ')}. A flag is a prompt to check, not a finding of fault.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={!ready} className="inline-flex items-center justify-center rounded border border-[var(--color-accent)] bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50">
          Create the brief
        </button>
        <span className="text-xs text-[var(--color-muted)]">Created as a draft. You edit it, then send it for review.</span>
      </div>
    </form>
  )
}

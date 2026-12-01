import Link from 'next/link'
import type { ReactNode } from 'react'
import { BUTTON, CODE, Field, GRID2, INPUT, LINK, Tag } from '@/components/marketing/ui'
import { hrefFor } from '@/lib/marketing/links'
import {
  ANGLE_FAMILIES, CTA_TYPES, FUNNEL_STAGES, OFFER_TYPES, PROOF_TYPES, STORY_TYPES, VISUAL_TREATMENTS, classify, type AngleData, type ConceptTaxonomy,
} from '@/lib/marketing/taxonomy'
import { FORMATS, type Angle, type Concept } from '@/lib/marketing/types'

/**
 * How the library describes an angle and classifies a concept, shown where the
 * angle and the concept already live. Reference material: nothing on these
 * panels selects, ranks or schedules anything.
 */

const MUTED = 'text-[var(--color-muted)]'
const label = (vocabulary: Record<string, string>, key: string | null | undefined) => (key ? vocabulary[key] ?? key : null)

function Row({ name, children }: { name: string; children: ReactNode }) {
  if (children === null || children === undefined || children === '' || children === false) return null
  return (
    <div className="grid grid-cols-1 gap-x-3 gap-y-0.5 text-sm sm:grid-cols-[11rem_1fr]">
      <dt className={`text-xs font-medium ${MUTED}`}>{name}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  )
}

export function FamilyTag({ angle }: { angle: Pick<Angle, 'data'> }) {
  const family = (angle.data as AngleData | null | undefined)?.family
  return family && ANGLE_FAMILIES[family] ? <Tag title={ANGLE_FAMILIES[family].about}>{ANGLE_FAMILIES[family].label}</Tag> : null
}

/** The structured description of an angle. Renders nothing for an angle nobody has described. */
export function AngleDescription({ angle, knowledge, research }: { angle: Pick<Angle, 'data'>; knowledge: Map<string, string>; research?: Map<string, { id: string; advertiser: string | null; country: string | null }> }) {
  const d = (angle.data ?? {}) as AngleData
  if (!Object.keys(d).length) return null
  const mechanism = d.mechanism === 'both' ? 'Emotional and rational' : d.mechanism === 'emotional' ? 'Emotional' : d.mechanism === 'rational' ? 'Rational' : null
  return (
    <dl className="flex flex-col gap-2 rounded border border-[var(--color-line)] p-3">
      <p className={`text-[11px] leading-4 ${MUTED}`}>Library description. Reference for planning: an angle being described here does not select it for any client.</p>
      <Row name="Family">{d.family && ANGLE_FAMILIES[d.family] ? <>{ANGLE_FAMILIES[d.family].label}<span className={`block text-xs ${MUTED}`}>{ANGLE_FAMILIES[d.family].about}</span></> : null}</Row>
      <Row name="Patient question">{d.question}</Row>
      <Row name="Strategic rationale">{d.rationale}</Row>
      <Row name="Mechanism">{mechanism}</Row>
      <Row name="Clinical dependencies">{d.clinical}</Row>
      <Row name="Proof required">{d.proof}</Row>
      <Row name="Suggested formats">{d.formats?.map((f) => FORMATS[f]?.label ?? f).join(' · ')}</Row>
      <Row name="Content structures">{d.structures?.length ? <ul className="list-disc pl-4">{d.structures.map((s) => <li key={s}>{s}</li>)}</ul> : null}</Row>
      <Row name="Funnel stages">{d.funnel?.map((s) => FUNNEL_STAGES[s] ?? s).join(' → ')}</Row>
      <Row name="Call-to-action approaches">{d.cta?.map((c) => CTA_TYPES[c] ?? c).join(' · ')}</Row>
      <Row name="Landing page must match">{d.landing}</Row>
      <Row name="Trademark and compliance">{d.compliance}</Row>
      <Row name="Sources">
        {d.sources?.length ? (
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            {d.sources.map((code) => knowledge.has(code)
              ? <Link key={code} href={`/marketing/intelligence/${knowledge.get(code)}`} className={LINK}><span className={CODE}>{code}</span></Link>
              : <span key={code} className={CODE} title="Not in the knowledge library yet">{code}</span>)}
          </span>
        ) : null}
      </Row>
      <Row name="Observed advertising">
        {d.research?.some((id) => research?.has(id)) ? (
          <>
            <span className="flex flex-col gap-0.5">
              {d.research.filter((id) => research?.has(id)).map((id) => {
                const r = research!.get(id)!
                return <Link key={id} href={`/marketing/research/${r.id}`} className={LINK}>{r.advertiser ?? 'Advertiser not recorded'}{r.country ? ` · ${r.country}` : ''} <span className={CODE}>{id}</span></Link>
              })}
            </span>
            <span className={`block text-xs ${MUTED}`}>Advertisers seen using a similar angle. That it was used is not evidence that it works, and it is not a reason to prefer it.</span>
          </>
        ) : null}
      </Row>
      <Row name="Related records">{d.related?.length ? <span className="flex flex-wrap gap-x-3 gap-y-1">{d.related.map((code) => <span key={code} className={CODE}>{code}</span>)}</span> : null}</Row>
    </dl>
  )
}

function Select({ name, value, options, disabled }: { name: string; value?: string; options: Record<string, string>; disabled?: boolean }) {
  return (
    <select name={name} defaultValue={value ?? ''} disabled={disabled} className={INPUT}>
      <option value="">Not classified</option>
      {Object.entries(options).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  )
}

/**
 * The twelve creative-diversity dimensions for one concept: the ones that
 * already have fields are read from them, the rest are edited here.
 */
export function ConceptClassification({
  concept, primaryAngle, siblings, items, action, back, canWrite,
}: {
  concept: Concept
  primaryAngle: Angle | null
  /** Other master concepts of the same playbook, as candidates for "iteration of". */
  siblings: Pick<Concept, 'id' | 'code' | 'title'>[]
  items: { motivation: Map<string, string>; objection: Map<string, string> }
  action: (form: FormData) => Promise<void>
  back: string
  canWrite: boolean
}) {
  const t = (concept.taxonomy ?? {}) as ConceptTaxonomy
  const c = classify({ ...concept, taxonomy: t }, primaryAngle ? { code: primaryAngle.code, data: primaryAngle.data as AngleData } : null)
  const parent = siblings.find((s) => s.id === concept.iteration_of)
  const family = c.family && ANGLE_FAMILIES[c.family] ? ANGLE_FAMILIES[c.family].label : null
  return (
    <div className="flex flex-col gap-4">
      <p className={`text-xs leading-5 ${MUTED}`}>
        Two creatives are different concepts when they differ in motivation, objection, message, offer, proof, storytelling approach or angle. A change of colour, crop, aspect ratio, text position or a reworded line is the same concept; the same idea in another format is a format variation and is tracked without counting as a new concept. A ClearAdvance framework, not a Meta specification.
      </p>
      <dl className="flex flex-col gap-2">
        <Row name="Concept family">{family ?? <span className={MUTED}>Its primary angle has no family yet</span>}</Row>
        <Row name="Primary angle">{primaryAngle ? <Link href={hrefFor('angle', primaryAngle.id, primaryAngle.code)} className={LINK}><span className={CODE}>{primaryAngle.code}</span> {primaryAngle.title}</Link> : null}</Row>
        <Row name="Audience motivation">{concept.motivations.length ? concept.motivations.map((m) => items.motivation.get(m) ?? m).join(' · ') : <span className={MUTED}>None linked (edit the concept below)</span>}</Row>
        <Row name="Objection">{concept.objections.length ? concept.objections.map((o) => items.objection.get(o) ?? o).join(' · ') : <span className={MUTED}>None linked</span>}</Row>
        <Row name="Format">{concept.formats.map((f) => FORMATS[f]?.label ?? f).join(' · ')}</Row>
        <Row name="Iteration of">{parent ? <><span className={CODE}>{parent.code}</span> {parent.title} <Tag tone="info">Iteration: not counted as a distinct concept</Tag></> : <span className={MUTED}>Stands on its own</span>}</Row>
      </dl>
      <form action={action} className="flex flex-col gap-3 border-t border-[var(--color-line)] pt-3">
        <input type="hidden" name="id" value={concept.id} /><input type="hidden" name="back" value={back} />
        <fieldset disabled={!canWrite} className="flex min-w-0 flex-col gap-3">
          <div className={GRID2}>
            <Field label="Message" wide hint="The one sentence this creative says. Two creatives with the same message are one concept."><input name="message" defaultValue={t.message ?? ''} maxLength={240} className={INPUT} /></Field>
            <Field label="Offer"><Select name="offer" value={t.offer} options={OFFER_TYPES} /></Field>
            <Field label="Proof mechanism"><Select name="proof" value={t.proof} options={PROOF_TYPES} /></Field>
            <Field label="Storytelling approach"><Select name="story" value={t.story} options={STORY_TYPES} /></Field>
            <Field label="Visual treatment"><Select name="visual" value={t.visual} options={VISUAL_TREATMENTS} /></Field>
            <Field label="Call to action"><Select name="cta_type" value={t.cta} options={CTA_TYPES} /></Field>
            <Field label="Iteration of" hint="Choose a concept only if this one reworks it. Leave empty for a concept in its own right.">
              <select name="iteration_of" defaultValue={concept.iteration_of ?? ''} className={INPUT}>
                <option value="">None: a concept in its own right</option>
                {siblings.filter((s) => s.id !== concept.id).map((s) => <option key={s.id} value={s.id}>{s.code} · {s.title}</option>)}
              </select>
            </Field>
            <Field label="Funnel stages" wide hint="The stages this message suits. A description of the message, never of a person.">
              <span className="flex flex-wrap gap-x-4 gap-y-1">
                {Object.entries(FUNNEL_STAGES).map(([key, text]) => (
                  <span key={key} className="flex items-center gap-1.5 text-sm"><input type="checkbox" name="funnel" value={key} defaultChecked={t.funnel?.includes(key as keyof typeof FUNNEL_STAGES)} />{text}</span>
                ))}
              </span>
            </Field>
          </div>
          {canWrite ? <div><button type="submit" className={BUTTON}>Save classification</button></div> : null}
        </fieldset>
      </form>
      {label(OFFER_TYPES, t.offer) === null && !t.message ? <p className={`text-xs ${MUTED}`}>Not classified yet. An unclassified concept cannot be compared with others for distinctness.</p> : null}
    </div>
  )
}

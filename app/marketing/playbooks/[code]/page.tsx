import Link from 'next/link'
import { notFound } from 'next/navigation'
import { StrategyAnchor } from '@/components/marketing/strategy-anchor'
import { ArchiveButton, AwarenessChecks, FormatChecks, RequireChecks, ReviewButton, awarenessText, requiresText } from '@/components/marketing/strategy-forms'
import { AngleDescription, FamilyTag } from '@/components/marketing/classification'
import { humanise } from '@/components/marketing/strategy-tags'
import {
  BUTTON, BUTTON_PRIMARY, BUTTON_SMALL, CODE, Caveat, Empty, Fact, Field, Figure, GRID2, GRID4, INPUT, LINK, Notice, PageHeader, Panel, ReviewTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH,
  Tabs, Tag, fmtWhen,
} from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { diffPlaybooks, list, loadPlaybook, loadPlaybookVersion, must, type PlaybookDiff, type PlaybookSnapshot } from '@/lib/marketing/service'
import { awarenessCoverage } from '@/lib/marketing/status'
import { ANGLE_FAMILIES, type AngleData } from '@/lib/marketing/taxonomy'
import { AWARENESS, FORMATS, type Angle, type Concept, type Hook, type MktPermission, type PlaybookItem, type Treatment } from '@/lib/marketing/types'
import { staffNames } from '../../intelligence/people'
import { addAngle, addConcept, addItem, createPlaybook, publishVersion, saveAngle, saveItem, saveSections, setMaturity } from '../actions'

export const dynamic = 'force-dynamic'

const TABS: [string, string][] = [['overview', 'Overview'], ['angles', 'Angles, concepts & hooks'], ['audience', 'Audience & offer'], ['versions', 'Versions']]
// The sections a playbook is expected to have. A playbook may carry others; these are offered even when empty.
const SECTIONS = ['overview', 'objectives', 'restrictions', 'landing_page', 'assistant_knowledge', 'qualification', 'follow_up', 'metrics', 'testing_priorities']
const ITEM_GROUPS: [PlaybookItem['kind'], string, string][] = [
  ['persona', 'Personas', 'Who the patient is.'],
  ['motivation', 'Motivations', 'Why they would act.'],
  ['objection', 'Objections', 'What holds them back.'],
  ['offer_template', 'Offer templates', 'Shapes of offer a client may adapt. A template is not an offer: each client approves its own.'],
  ['visual_direction', 'Visual directions', 'How the creative may look.'],
  ['format', 'Formats', 'Format notes specific to this treatment.'],
]
const DETAILS = 'rounded border border-[var(--color-line)] bg-[var(--color-panel)]'
const SUMMARY = 'cursor-pointer px-4 py-2.5 text-sm font-medium'
const MUTED = 'text-[var(--color-muted)]'

type Can = (permission: MktPermission) => boolean
type Query = { tab?: string; archived?: string; family?: string; error?: string; ok?: string }

export default async function PlaybookPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<Query> }) {
  const [{ db, can }, { code: rawCode }, q] = await Promise.all([requireMarketing(), params, searchParams])
  const code = decodeURIComponent(rawCode).toUpperCase()
  if (!/^[A-Z0-9]{2,6}$/.test(code)) notFound()
  const treatment = (await must(db.from('mkt_treatments').select('*').eq('code', code).maybeSingle(), 'treatment')) as unknown as Treatment | null
  if (!treatment) notFound()
  const base = `/marketing/playbooks/${treatment.code}`
  const crumbs: [string, string][] = [['Treatment playbooks', '/marketing/playbooks']]
  const playbookRow = (await must(db.from('mkt_playbooks').select('id').eq('treatment_id', treatment.id).maybeSingle(), 'playbook')) as { id: string } | null

  if (!playbookRow) {
    return (
      <>
        <PageHeader title={treatment.name} crumbs={crumbs} lead={<span className={CODE}>{treatment.code}</span>} />
        <Notice error={q.error} ok={q.ok} />
        <Empty action={can('write') ? <form action={createPlaybook}><input type="hidden" name="code" value={treatment.code} /><button type="submit" className={BUTTON_PRIMARY}>Create the playbook</button></form> : null}>
          This treatment has no playbook yet. A playbook holds its angles, concepts and hooks, and is what a client inherits.
        </Empty>
      </>
    )
  }

  const pb = await loadPlaybook(db, playbookRow.id)
  const tab = TABS.some(([key]) => key === q.tab) ? q.tab! : 'overview'
  const showArchived = q.archived === '1'
  const master = pb.concepts.filter((c) => !c.client_id)

  return (
    <>
      <PageHeader
        title={pb.row.title}
        crumbs={crumbs}
        lead={<><span className={CODE}>{treatment.code}</span> · {treatment.name}{treatment.name_bg ? <span lang="bg"> · {treatment.name_bg}</span> : null}</>}
        actions={
          <>
            {pb.row.maturity === 'starter' ? <Tag tone="wait">Starter — needs clinical and strategic review</Tag> : <Tag tone="good">Developed</Tag>}
            {pb.row.published_version ? <Tag tone="info">Published v{pb.row.published_version}</Tag> : <Tag>Not published</Tag>}
          </>
        }
      />
      <Notice error={q.error} ok={q.ok} />
      <Tabs tabs={TABS} active={tab} base={base} />
      {/* A link to an angle, concept or hook carries only its code; whichever tab it lands on, send it to the one that has it. */}
      <StrategyAnchor fallback={tab !== 'angles' ? `${base}?tab=angles` : !showArchived ? `${base}?tab=angles&archived=1` : undefined} />

      {tab === 'overview' ? <Overview base={base} pb={pb} master={master} can={can} /> : null}
      {tab === 'angles' ? <Angles base={base} treatment={treatment} pb={pb} can={can} showArchived={showArchived} clients={await clientCodes(db, pb.concepts)} family={q.family ?? ''} knowledgeIds={await knowledgeIds(db, pb.angles)} research={await observedAds(db, pb.angles)} /> : null}
      {tab === 'audience' ? <Audience base={base} pb={pb} can={can} showArchived={showArchived} /> : null}
      {tab === 'versions' ? <Versions base={base} pb={pb} master={master} can={can} db={db} /> : null}
    </>
  )
}

type Loaded = Awaited<ReturnType<typeof loadPlaybook>>
type DbClient = Awaited<ReturnType<typeof requireMarketing>>['db']

/** Ids of the knowledge items the angles cite, so each citation can be a link. */
async function knowledgeIds(db: DbClient, angles: Angle[]): Promise<Map<string, string>> {
  const codes = [...new Set(angles.flatMap((a) => ((a.data ?? {}) as AngleData).sources ?? []))]
  if (!codes.length) return new Map()
  return new Map((await list<{ id: string; code: string }>(db.from('mkt_knowledge').select('id, code').in('code', codes), 'knowledge')).map((k) => [k.code, k.id]))
}

/** The research records the angles cross-reference, by Library id. */
async function observedAds(db: DbClient, angles: Angle[]): Promise<Map<string, { id: string; advertiser: string | null; country: string | null }>> {
  const ids = [...new Set(angles.flatMap((a) => ((a.data ?? {}) as AngleData).research ?? []))]
  if (!ids.length) return new Map()
  const rows = await list<{ id: string; advertiser: string | null; country: string | null; external_ad_id: string }>(db.from('mkt_research').select('id, advertiser, country, external_ad_id').in('external_ad_id', ids).neq('status', 'archived'), 'research')
  return new Map(rows.map((r) => [r.external_ad_id, r]))
}

async function clientCodes(db: DbClient, concepts: Concept[]): Promise<Map<string, string>> {
  const ids = [...new Set(concepts.map((c) => c.client_id).filter((x): x is string => Boolean(x)))]
  if (!ids.length) return new Map()
  const rows = await list<{ id: string; code: string }>(db.from('mkt_clients').select('id, code').in('id', ids), 'clients')
  return new Map(rows.map((r) => [r.id, r.code]))
}

// ---------------------------------------------------------------- overview
function Overview({ base, pb, master, can }: { base: string; pb: Loaded; master: Concept[]; can: Can }) {
  const back = `${base}?tab=overview`
  const angles = pb.angles.filter((a) => !a.archived)
  const concepts = master.filter((c) => !c.archived)
  const conceptIds = new Set(concepts.map((c) => c.id))
  const hooks = pb.hooks.filter((h) => !h.archived && conceptIds.has(h.concept_id))
  const items = pb.items.filter((i) => !i.archived)
  const unreviewed = [...angles, ...concepts, ...hooks, ...items].filter((x) => x.review_state === 'needs_review').length
  const coverage = awarenessCoverage(concepts.map((c) => ({ awareness: c.awareness, active: c.review_state === 'reviewed' })))
  const untagged = concepts.filter((c) => !c.awareness.length).length
  // "_" keys are sign-offs recorded on the review page, shown under Maturity, never edited as a section.
  const keys = [...new Set([...SECTIONS, ...Object.keys(pb.row.sections)])].filter((k) => !k.startsWith('_'))
  const signoff = (key: 'language' | 'clinical') => pb.row.sections[`_${key}_reviewed_by`] ? `${pb.row.sections[`_${key}_reviewed_by`]}, ${pb.row.sections[`_${key}_reviewed_on`] ?? 'date not recorded'}` : null

  return (
    <>
      {pb.row.maturity === 'starter' ? (
        <Caveat>
          This is a starter playbook. It was drafted as a first version to work from and has not had clinical or strategic review. Treat what it says as proposals to check, not as validated marketing intelligence.
        </Caveat>
      ) : null}

      <dl className={GRID4}>
        <Figure label="Angles" value={angles.length} />
        <Figure label="Concepts" value={concepts.length} note="Master library; client-made concepts are not counted." />
        <Figure label="Hooks" value={hooks.length} />
        <Figure label="Needs review" value={unreviewed} note="Angles, concepts, hooks and audience items still labelled as starter content." />
      </dl>

      <Panel
        title="Maturity"
        note="Whether this playbook has been reviewed as a whole. It changes the label everyone sees, nothing else."
        actions={can('publish_master') ? (
          <form action={setMaturity}>
            <input type="hidden" name="playbook_id" value={pb.row.id} /><input type="hidden" name="back" value={back} />
            <input type="hidden" name="maturity" value={pb.row.maturity === 'starter' ? 'developed' : 'starter'} />
            <button type="submit" className={BUTTON_SMALL}>{pb.row.maturity === 'starter' ? 'Mark as developed' : 'Return to starter'}</button>
          </form>
        ) : null}
      >
        <p className="text-sm">
          {pb.row.maturity === 'starter'
            ? 'Starter: needs clinical and strategic review. Mark it as developed only once a clinician has checked the claims and a strategist has checked the angles.'
            : 'Developed: the playbook has had clinical and strategic review. Individual angles, concepts and hooks still carry their own review state.'}
        </p>
        <ul className="mt-2 flex flex-col gap-1 text-sm">
          <li>{signoff('language') ? <>Bulgarian copy read by a native speaker: <span className="font-medium">{signoff('language')}</span></> : <Tag tone="wait">Bulgarian copy: not yet reviewed by a native speaker</Tag>}</li>
          <li>{signoff('clinical') ? <>Clinical review: <span className="font-medium">{signoff('clinical')}</span></> : <Tag tone="wait">Clinical review: not recorded</Tag>}</li>
        </ul>
        <p className={`mt-1 text-xs ${MUTED}`}>Recorded by a person on the <Link href="/marketing/review" className={LINK}>review queue</Link>.</p>
      </Panel>

      <Panel title="Awareness coverage of the library" note="How many concepts speak to each level of awareness. A concept tagged with several levels is counted at each.">
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead><tr><th className={TH}>Level</th><th className={TH}>Concepts</th><th className={TH}>Of which reviewed</th></tr></thead>
            <tbody>
              {coverage.map((row) => (
                <tr key={row.level}>
                  <td className={TD}>{row.level} · {AWARENESS[row.level]}</td>
                  <td className={`${TD} tabular-nums`}>{row.total}{row.total === 0 ? <span className="ml-2"><Tag tone="wait">Gap</Tag></span> : null}</td>
                  <td className={`${TD} tabular-nums`}>{row.active}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {untagged ? <p className={`mt-2 text-xs ${MUTED}`}>{untagged} concept{untagged === 1 ? ' has' : 's have'} no awareness level and {untagged === 1 ? 'is' : 'are'} not in this table.</p> : null}
      </Panel>

      <Panel title="Playbook sections" note="The working text. Clients see it once a version is published and they accept it.">
        {can('write') ? (
          <form action={saveSections} className="flex flex-col gap-4">
            <input type="hidden" name="playbook_id" value={pb.row.id} /><input type="hidden" name="back" value={back} />
            <Field label="Playbook title"><input name="title" required defaultValue={pb.row.title} className={INPUT} /></Field>
            {keys.map((key) => (
              <div key={key}>
                <input type="hidden" name="key" value={key} />
                <Field label={humanise(key)}><textarea name={`section_${key}`} defaultValue={pb.row.sections[key] ?? ''} className={`${TEXTAREA} min-h-28`} /></Field>
              </div>
            ))}
            <p className={`text-xs ${MUTED}`}>A section left empty is removed when you save.</p>
            <fieldset className="flex flex-col gap-3 rounded border border-dashed border-[var(--color-line)] p-3">
              <legend className="px-1 text-xs font-medium text-[var(--color-muted)]">Add a section</legend>
              <Field label="Section name" hint="For example: seasonality."><input name="new_key" maxLength={40} className={`${INPUT} max-w-xs`} /></Field>
              <Field label="Text"><textarea name="new_body" className={TEXTAREA} /></Field>
            </fieldset>
            <div><button type="submit" className={BUTTON_PRIMARY}>Save sections</button></div>
          </form>
        ) : keys.some((k) => pb.row.sections[k]) ? (
          <dl className="flex flex-col gap-4">{Object.entries(pb.row.sections).filter(([key]) => !key.startsWith('_')).map(([key, body]) => <Fact key={key} label={humanise(key)}>{body}</Fact>)}</dl>
        ) : (
          <p className={`text-sm ${MUTED}`}>No sections written yet.</p>
        )}
      </Panel>
    </>
  )
}

// ------------------------------------------------------------------ angles
function AngleFields({ angle }: { angle?: Angle }) {
  return (
    <>
      <div className={GRID2}>
        <Field label="Title" wide><input name="title" required defaultValue={angle?.title} className={INPUT} /></Field>
        <Field label="Motivation" hint="The patient's reason, in a sentence."><textarea name="motivation" defaultValue={angle?.motivation} className={TEXTAREA} /></Field>
        <Field label="Description"><textarea name="description" defaultValue={angle?.description} className={TEXTAREA} /></Field>
        <Field label="Example hook" hint="In natural Bulgarian."><textarea name="example_hook" lang="bg" defaultValue={angle?.example_hook ?? ''} className={TEXTAREA} /></Field>
        <Field label="Restrictions" hint="What must not be said or shown under this angle."><textarea name="restrictions" defaultValue={angle?.restrictions ?? ''} className={TEXTAREA} /></Field>
        <Field label="Priority" hint="Lower comes first."><input name="priority" type="number" min={0} step={1} defaultValue={angle?.priority ?? 100} className={`${INPUT} max-w-28`} /></Field>
      </div>
      <AwarenessChecks selected={angle?.awareness ?? []} />
      <RequireChecks selected={angle?.requires ?? []} />
    </>
  )
}

function HookLine({ concept, hook, own }: { concept: Concept; hook: Hook; own: boolean }) {
  return (
    <li id={own ? `${concept.code}-${hook.short_code}` : undefined} className={`flex scroll-mt-4 flex-wrap items-baseline gap-2 text-sm ${hook.archived ? MUTED : ''}`}>
      <span className={CODE}>{hook.short_code}</span>
      <span lang={hook.language} className="min-w-0 flex-1 break-words">{hook.text}</span>
      {hook.archived ? <Tag>Archived</Tag> : <ReviewTag state={hook.review_state} />}
    </li>
  )
}

function Angles({ base, treatment, pb, can, showArchived, clients, family, knowledgeIds, research }: { base: string; treatment: Treatment; pb: Loaded; can: Can; showArchived: boolean; clients: Map<string, string>; family: string; knowledgeIds: Map<string, string>; research: Map<string, { id: string; advertiser: string | null; country: string | null }> }) {
  const familyOf = (a: Angle) => ((a.data ?? {}) as AngleData).family ?? ''
  const families = Object.keys(ANGLE_FAMILIES).filter((f) => pb.angles.some((a) => familyOf(a) === f))
  const chosen = families.includes(family) ? family : ''
  const tabHref = `${base}?tab=angles${showArchived ? '&archived=1' : ''}${chosen ? `&family=${chosen}` : ''}`
  const angles = pb.angles.filter((a) => (showArchived || !a.archived) && (!chosen || familyOf(a) === chosen))
  const hidden = pb.angles.filter((a) => a.archived).length + pb.concepts.filter((c) => c.archived).length + pb.hooks.filter((h) => h.archived).length
  const conceptById = new Map(pb.concepts.map((c) => [c.id, c]))

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={`max-w-3xl text-sm ${MUTED}`}>
          An angle is the strategic reason a patient may engage; a concept is one creative idea expressing it; a hook is the opening message of a concept. Codes are permanent: creative names are built from them.
        </p>
        {hidden ? (
          <Link href={`${base}?tab=angles${showArchived ? '' : '&archived=1'}`} className={BUTTON_SMALL}>{showArchived ? 'Hide archived' : `Show archived (${hidden})`}</Link>
        ) : null}
      </div>

      {families.length ? (
        <nav aria-label="Angle families" className="flex flex-wrap items-center gap-2 text-xs">
          <span className={MUTED}>Family:</span>
          <Link href={`${base}?tab=angles${showArchived ? '&archived=1' : ''}`} className={`${BUTTON_SMALL} ${chosen ? '' : 'font-semibold'}`}>All ({pb.angles.filter((a) => showArchived || !a.archived).length})</Link>
          {families.map((f) => (
            <Link key={f} href={`${base}?tab=angles${showArchived ? '&archived=1' : ''}&family=${f}`} title={ANGLE_FAMILIES[f].about} className={`${BUTTON_SMALL} ${chosen === f ? 'font-semibold' : ''}`}>
              {ANGLE_FAMILIES[f].label} ({pb.angles.filter((a) => (showArchived || !a.archived) && familyOf(a) === f).length})
            </Link>
          ))}
          <span className={MUTED}>Families group angles for browsing. The order is not a ranking.</span>
        </nav>
      ) : null}

      {angles.length ? angles.map((angle) => {
        const back = `${tabHref}#${angle.code}`
        const links = pb.conceptAngles.filter((l) => l.angle_id === angle.id)
        const concepts = links
          .map((l) => ({ link: l, concept: conceptById.get(l.concept_id) }))
          .filter((x): x is { link: typeof x.link; concept: Concept } => Boolean(x.concept) && (showArchived || !x.concept!.archived))
          .sort((a, b) => a.concept.code.localeCompare(b.concept.code))
        return (
          <details key={angle.id} id={angle.code} className={`${DETAILS} scroll-mt-4`}>
            <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-4 py-2.5 text-sm">
              <span className={CODE}>{angle.code}</span>
              <span className={`min-w-0 font-medium ${angle.archived ? MUTED : ''}`}>{angle.title}</span>
              {angle.archived ? <Tag>Archived</Tag> : <ReviewTag state={angle.review_state} />}
              <FamilyTag angle={angle} />
              <span className={`text-xs ${MUTED}`}>{concepts.length} concept{concepts.length === 1 ? '' : 's'}</span>
            </summary>
            <div className="flex flex-col gap-4 border-t border-[var(--color-line)] p-4">
              <dl className={GRID2}>
                <Fact label="Motivation">{angle.motivation}</Fact>
                <Fact label="Description">{angle.description}</Fact>
                <Fact label="Example hook">{angle.example_hook ? <span lang="bg">{angle.example_hook}</span> : null}</Fact>
                <Fact label="Restrictions">{angle.restrictions}</Fact>
                <Fact label="Awareness">{awarenessText(angle.awareness)}</Fact>
                <Fact label="Requires verified with the clinic">{requiresText(angle.requires)}</Fact>
                <AngleDescription angle={angle} knowledge={knowledgeIds} research={research} />
              </dl>

              {can('write') ? (
                <div className="flex flex-wrap items-start gap-2">
                  {can('approve') && !angle.archived ? <ReviewButton kind="angle" id={angle.id} state={angle.review_state} back={back} /> : null}
                  <ArchiveButton kind="angle" id={angle.id} archived={angle.archived} back={back} />
                  <details className="w-full rounded border border-[var(--color-line)]">
                    <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Edit angle</summary>
                    <form action={saveAngle} className="flex flex-col gap-4 border-t border-[var(--color-line)] p-3">
                      <input type="hidden" name="id" value={angle.id} /><input type="hidden" name="back" value={back} />
                      <AngleFields angle={angle} />
                      <div><button type="submit" className={BUTTON_PRIMARY}>Save angle</button></div>
                    </form>
                  </details>
                </div>
              ) : null}

              <div className="flex flex-col gap-3">
                <h3 className={`text-xs font-medium uppercase tracking-wide ${MUTED}`}>Concepts</h3>
                {concepts.length ? concepts.map(({ link, concept }) => {
                  const hooks = pb.hooks.filter((h) => h.concept_id === concept.id && (showArchived || !h.archived))
                  return (
                    // A concept that serves several angles appears under each, but carries its anchor only under its primary one.
                    <div key={concept.id} id={link.is_primary ? concept.code : undefined} className="scroll-mt-4 rounded border border-[var(--color-line)] p-3">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className={CODE}>{concept.code}</span>
                        <Link href={`${base}/concepts/${concept.id}`} className={`${LINK} font-medium`}>{concept.title}</Link>
                        {concept.archived ? <Tag>Archived</Tag> : <ReviewTag state={concept.review_state} />}
                        {!link.is_primary ? <Tag title="This concept's home is another angle; it is linked here, not copied.">Also serves this angle</Tag> : null}
                        {concept.client_id ? <Tag tone="info" title="Made in a client's work. Not part of the master library or of published versions.">Client-made · {clients.get(concept.client_id) ?? 'client'}</Tag> : null}
                      </div>
                      {concept.idea ? <p className="mt-1.5 whitespace-pre-wrap text-sm">{concept.idea}</p> : null}
                      <p className={`mt-1.5 text-xs ${MUTED}`}>
                        Formats: {concept.formats.length ? concept.formats.map((f) => FORMATS[f]?.label ?? f).join(', ') : '—'} · Awareness: {awarenessText(concept.awareness) || '—'}
                      </p>
                      {hooks.length ? (
                        <ul className="mt-2 flex flex-col gap-1.5 border-t border-[var(--color-line)] pt-2">
                          {hooks.map((hook) => <HookLine key={hook.id} concept={concept} hook={hook} own={link.is_primary} />)}
                        </ul>
                      ) : (
                        <p className={`mt-2 border-t border-[var(--color-line)] pt-2 text-xs ${MUTED}`}>No hooks yet. <Link href={`${base}/concepts/${concept.id}#hooks`} className={LINK}>Add one</Link>.</p>
                      )}
                    </div>
                  )
                }) : <p className={`text-sm ${MUTED}`}>No concept expresses this angle yet.</p>}

                {can('write') && !angle.archived ? (
                  <details className="rounded border border-dashed border-[var(--color-line)]">
                    <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Add a concept under {angle.code}</summary>
                    <form action={addConcept} className="flex flex-col gap-4 border-t border-[var(--color-line)] p-3">
                      <input type="hidden" name="angle_id" value={angle.id} /><input type="hidden" name="back" value={back} />
                      <div className={GRID2}>
                        <Field label="Title" wide><input name="title" required className={INPUT} /></Field>
                        <Field label="Idea" hint="The creative idea in two or three sentences."><textarea name="idea" className={TEXTAREA} /></Field>
                        <Field label="Visual"><textarea name="visual" className={TEXTAREA} /></Field>
                      </div>
                      <FormatChecks selected={[]} />
                      <p className={`text-xs ${MUTED}`}>The code is assigned on saving. The remaining fields and the hooks are filled in on the concept&apos;s page.</p>
                      <div><button type="submit" className={BUTTON}>Add concept</button></div>
                    </form>
                  </details>
                ) : null}
              </div>
            </div>
          </details>
        )
      }) : (
        <Empty>No angles yet. An angle is the strategic reason a patient may engage with this treatment; add the first one below.</Empty>
      )}

      {can('write') ? (
        <details className={DETAILS}>
          <summary className={SUMMARY}>Add an angle</summary>
          <form action={addAngle} className="flex flex-col gap-4 border-t border-[var(--color-line)] p-4">
            <input type="hidden" name="playbook_id" value={pb.row.id} /><input type="hidden" name="back" value={tabHref} />
            <p className={`text-xs ${MUTED}`}>The code is assigned on saving as <span className={CODE}>{treatment.code}-A##</span> and does not change afterwards.</p>
            <AngleFields />
            <div><button type="submit" className={BUTTON_PRIMARY}>Add angle</button></div>
          </form>
        </details>
      ) : null}
    </>
  )
}

// ---------------------------------------------------------------- audience
function Audience({ base, pb, can, showArchived }: { base: string; pb: Loaded; can: Can; showArchived: boolean }) {
  const tabHref = `${base}?tab=audience${showArchived ? '&archived=1' : ''}`
  const archivedCount = pb.items.filter((i) => i.archived).length
  const groups = ITEM_GROUPS.filter(([kind]) => kind !== 'format' || pb.items.some((i) => i.kind === 'format'))

  return (
    <>
      {archivedCount ? (
        <div><Link href={`${base}?tab=audience${showArchived ? '' : '&archived=1'}`} className={BUTTON_SMALL}>{showArchived ? 'Hide archived' : `Show archived (${archivedCount})`}</Link></div>
      ) : null}
      {groups.map(([kind, title, note]) => {
        const items = pb.items.filter((i) => i.kind === kind && (showArchived || !i.archived))
        const back = `${tabHref}#${kind}`
        return (
          <Panel key={kind} id={kind} title={title} note={note}>
            <div className="flex flex-col gap-3">
              {items.length ? items.map((item) => {
                const data = Object.entries(item.data ?? {})
                return (
                  <div key={item.id} className="rounded border border-[var(--color-line)] p-3">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className={CODE}>{item.code}</span>
                      <span className={`font-medium ${item.archived ? MUTED : ''}`}>{item.title}</span>
                      {item.archived ? <Tag>Archived</Tag> : <ReviewTag state={item.review_state} />}
                    </div>
                    {item.body ? <p className="mt-1.5 whitespace-pre-wrap break-words text-sm">{item.body}</p> : null}
                    {data.length ? (
                      <dl className={`mt-2 ${GRID2}`}>
                        {data.map(([key, value]) => <Fact key={key} label={humanise(key)}>{typeof value === 'string' ? value : Array.isArray(value) ? value.join(', ') : JSON.stringify(value)}</Fact>)}
                      </dl>
                    ) : null}
                    {can('write') ? (
                      <div className="mt-2 flex flex-wrap items-start gap-2">
                        {can('approve') && !item.archived ? <ReviewButton kind="item" id={item.id} state={item.review_state} back={back} /> : null}
                        <ArchiveButton kind="item" id={item.id} archived={item.archived} back={back} />
                        <details className="w-full rounded border border-[var(--color-line)]">
                          <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Edit</summary>
                          <form action={saveItem} className="flex flex-col gap-3 border-t border-[var(--color-line)] p-3">
                            <input type="hidden" name="id" value={item.id} /><input type="hidden" name="back" value={back} />
                            <Field label="Title"><input name="title" required defaultValue={item.title} className={INPUT} /></Field>
                            <Field label="Description"><textarea name="body" defaultValue={item.body} className={TEXTAREA} /></Field>
                            <div><button type="submit" className={BUTTON}>Save</button></div>
                          </form>
                        </details>
                      </div>
                    ) : null}
                  </div>
                )
              }) : <p className={`text-sm ${MUTED}`}>None yet.</p>}

              {can('write') ? (
                <details className="rounded border border-dashed border-[var(--color-line)]">
                  <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Add to {title.toLowerCase()}</summary>
                  <form action={addItem} className="flex flex-col gap-3 border-t border-[var(--color-line)] p-3">
                    <input type="hidden" name="playbook_id" value={pb.row.id} /><input type="hidden" name="item_kind" value={kind} /><input type="hidden" name="back" value={back} />
                    <div className={GRID2}>
                      <Field label="Title"><input name="title" required className={INPUT} /></Field>
                      <Field label="Code" hint="Latin letters, digits and underscores. Left empty, it is made from the title. Concepts refer to it, so it does not change.">
                        <input name="code" maxLength={40} pattern="[A-Za-z0-9_\- ]*" className={`${INPUT} font-mono`} />
                      </Field>
                      <Field label="Description" wide><textarea name="body" className={TEXTAREA} /></Field>
                    </div>
                    <div><button type="submit" className={BUTTON}>Add</button></div>
                  </form>
                </details>
              ) : null}
            </div>
          </Panel>
        )
      })}
    </>
  )
}

// ---------------------------------------------------------------- versions
const DIFF_LABEL: Record<string, string> = { angle: 'Angle', concept: 'Concept', hook: 'Hook', item: 'Audience item', playbook: 'Playbook' }

function DiffLine({ tone, word, row, fields }: { tone: 'good' | 'stop' | 'wait'; word: string; row: { type: string; code: string; title: string }; fields?: string[] }) {
  return (
    <li className="flex flex-wrap items-baseline gap-2 text-sm">
      <Tag tone={tone}>{word}</Tag>
      <span className={`text-xs ${MUTED}`}>{DIFF_LABEL[row.type] ?? row.type}</span>
      <span className={CODE}>{row.code}</span>
      <span className="min-w-0 break-words">{row.title.length > 120 ? `${row.title.slice(0, 120)}…` : row.title}</span>
      {fields?.length ? <span className={`text-xs ${MUTED}`}>({fields.map((f) => humanise(f).toLowerCase()).join(', ')})</span> : null}
    </li>
  )
}

function Diff({ diff }: { diff: PlaybookDiff }) {
  const none = !diff.added.length && !diff.removed.length && !diff.changed.length
  if (none) return <p className={`text-sm ${MUTED}`}>No differences.</p>
  return (
    <ul className="flex flex-col gap-1.5">
      {diff.added.map((row) => <DiffLine key={`a${row.type}${row.code}`} tone="good" word="Added" row={row} />)}
      {diff.changed.map((row) => <DiffLine key={`c${row.type}${row.code}`} tone="wait" word="Changed" row={row} fields={row.fields} />)}
      {diff.removed.map((row) => <DiffLine key={`r${row.type}${row.code}`} tone="stop" word="Removed" row={row} />)}
    </ul>
  )
}

async function Versions({ base, pb, master, can, db }: { base: string; pb: Loaded; master: Concept[]; can: Can; db: DbClient }) {
  const published = pb.row.published_version
  // Exactly what publishing would snapshot: the master library, without what clients' own work produced.
  const masterIds = new Set(master.map((c) => c.id))
  const working: PlaybookSnapshot = {
    playbook: pb.playbook, items: pb.items, angles: pb.angles, concepts: master,
    conceptAngles: pb.conceptAngles.filter((x) => masterIds.has(x.concept_id)), hooks: pb.hooks.filter((h) => masterIds.has(h.concept_id)),
  }
  const [rows, snapshots, assigned] = await Promise.all([
    list<{ version: number; note: string | null; created_by: string | null; created_at: string }>(db.from('mkt_versions').select('version, note, created_by, created_at').eq('entity_type', 'playbook').eq('entity_id', pb.row.id).order('version', { ascending: false }), 'versions'),
    Promise.all(Array.from({ length: published }, (_, i) => loadPlaybookVersion(db, pb.row.id, i + 1))),
    list<{ client_id: string; playbook_version: number; status: string }>(db.from('mkt_client_treatments').select('client_id, playbook_version, status').eq('playbook_id', pb.row.id), 'client treatments'),
  ])
  const clients = assigned.length ? await list<{ id: string; code: string; name: string }>(db.from('mkt_clients').select('id, code, name').in('id', assigned.map((a) => a.client_id)), 'clients') : []
  const name = await staffNames(db, rows.map((r) => r.created_by))
  const snapshotOf = (version: number): PlaybookSnapshot | null => snapshots[version - 1] ?? null
  const latest = snapshotOf(published)
  const pending = diffPlaybooks(latest, working)
  const pendingCount = pending.added.length + pending.changed.length + pending.removed.length
  const clientsOn = (version: number) => assigned.filter((a) => a.playbook_version === version).map((a) => ({ ...a, client: clients.find((c) => c.id === a.client_id) })).filter((a) => a.client)
  const behind = assigned.filter((a) => a.playbook_version < published && a.status !== 'archived').length

  return (
    <>
      <Panel
        title={published ? `Working state compared with published version ${published}` : 'Working state (nothing published yet)'}
        note="What publishing now would put into the next version."
      >
        <div className="flex flex-col gap-4">
          {published && !latest ? <Caveat>The snapshot of version {published} could not be read, so everything is shown as added.</Caveat> : null}
          <Diff diff={pending} />
          <p className={`max-w-3xl text-xs ${MUTED}`}>
            Publishing does not move any client. Each client stays on the version it works from until someone reviews the changes on that client&apos;s page and accepts them; briefs and experiments keep the version they were written against.
          </p>
          {can('publish_master') ? (
            <form action={publishVersion} className="flex flex-col gap-3 border-t border-[var(--color-line)] pt-4">
              <input type="hidden" name="playbook_id" value={pb.row.id} /><input type="hidden" name="back" value={`${base}?tab=versions`} />
              {published && pendingCount === 0 ? <p className={`text-sm ${MUTED}`}>Nothing has changed since version {published}. Publishing now would make an identical version {published + 1}.</p> : null}
              {pb.row.maturity === 'starter' ? <Caveat>This playbook is still a starter. Publishing it makes it available to clients as starter content, labelled as such.</Caveat> : null}
              <Field label={`What version ${published + 1} changes`} hint="Required. Each client reads this when deciding whether to accept the update.">
                <textarea name="note" required maxLength={500} className={TEXTAREA} />
              </Field>
              <div><button type="submit" className={BUTTON_PRIMARY}>Publish version {published + 1}</button></div>
            </form>
          ) : (
            <p className={`border-t border-[var(--color-line)] pt-3 text-sm ${MUTED}`}>Publishing a version needs the permission to publish master intelligence.</p>
          )}
        </div>
      </Panel>

      <Panel title="Published versions" note={behind ? `${behind} client${behind === 1 ? ' is' : 's are'} on an older version than the latest.` : undefined}>
        {published ? (
          <div className="flex flex-col gap-3">
            {Array.from({ length: published }, (_, i) => published - i).map((version) => {
              const row = rows.find((r) => r.version === version)
              const snapshot = snapshotOf(version)
              const on = clientsOn(version)
              return (
                <details key={version} className="rounded border border-[var(--color-line)]" open={version === published}>
                  <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-sm">
                    <span className="font-medium">Version {version}</span>
                    {version === published ? <Tag tone="info">Latest</Tag> : null}
                    <span className={`text-xs ${MUTED}`}>{row ? `${fmtWhen(row.created_at)} · ${name(row.created_by)}` : 'Not recorded'} · {on.length} client{on.length === 1 ? '' : 's'}</span>
                  </summary>
                  <div className="flex flex-col gap-3 border-t border-[var(--color-line)] p-3">
                    <Fact label="Note">{row?.note}</Fact>
                    <div>
                      <p className={`mb-1 text-xs ${MUTED}`}>Clients on this version</p>
                      {on.length ? (
                        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                          {on.map((a) => <li key={a.client_id}><Link href={`/marketing/clients/${a.client!.code}`} className={LINK}>{a.client!.name}</Link>{a.status !== 'active' ? <span className={`ml-1 text-xs ${MUTED}`}>({a.status})</span> : null}</li>)}
                        </ul>
                      ) : <p className={`text-sm ${MUTED}`}>None.</p>}
                    </div>
                    <div>
                      <p className={`mb-1 text-xs ${MUTED}`}>{version === 1 ? 'Contents of the first version' : `Changes from version ${version - 1}`}</p>
                      {snapshot ? (
                        version === 1
                          ? <p className="text-sm">{snapshot.angles.length} angles, {snapshot.concepts.length} concepts, {snapshot.hooks.length} hooks, {snapshot.items.length} audience and offer items.</p>
                          : <Diff diff={diffPlaybooks(snapshotOf(version - 1), snapshot)} />
                      ) : <p className={`text-sm ${MUTED}`}>The snapshot of this version is not on file.</p>}
                    </div>
                  </div>
                </details>
              )
            })}
          </div>
        ) : (
          <p className={`text-sm ${MUTED}`}>No version has been published. A client can only be given this treatment on a published version; assigning the treatment to a client publishes the first one if none exists.</p>
        )}
      </Panel>
    </>
  )
}

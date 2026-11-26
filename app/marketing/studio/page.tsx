import Link from 'next/link'
import { StudioBuilder, type BuilderClient, type BuilderItem, type BuilderPlaybook } from '@/components/marketing/studio-builder'
import { BUTTON, BUTTON_PRIMARY, CODE, Empty, INPUT, LINK, Notice, PageHeader, Panel, StatusTag, TABLE, TABLE_WRAP, TD, TH, fmtWhen } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import type { DiversitySubject } from '@/lib/marketing/brief'
import { list } from '@/lib/marketing/service'
import { applicability } from '@/lib/marketing/status'
import { FORMATS, type Angle, type Brief, type Client, type ClientTreatment, type Concept, type ConceptAngle, type Hook, type Offer, type Override, type PlaybookItem, type Treatment } from '@/lib/marketing/types'

export const dynamic = 'force-dynamic'

const STATUSES = ['draft', 'in_review', 'approved', 'archived'] as const
const firstLine = (s: string | undefined): string | null => s?.split('\n')[0]?.trim() || null

/**
 * Creative Studio: the briefs that exist, and the builder that makes the next
 * one. The page loads the whole option tree once - clients, their treatments,
 * the playbooks those stand on - and hands it to the builder, so choosing is
 * instant and nothing is fetched from the browser.
 */
export default async function StudioPage({ searchParams }: { searchParams: Promise<{ client?: string; status?: string; concept?: string; error?: string; ok?: string }> }) {
  const q = await searchParams
  const { db, can } = await requireMarketing()

  const [clients, cts, treatments, offers, briefs] = await Promise.all([
    list<Client>(db.from('mkt_clients').select('*').neq('status', 'archived').order('name'), 'clients'),
    list<ClientTreatment>(db.from('mkt_client_treatments').select('*').neq('status', 'archived').order('priority'), 'client treatments'),
    list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments'),
    list<Offer>(db.from('mkt_offers').select('*').neq('status', 'retired').order('title'), 'offers'),
    list<Brief>(db.from('mkt_briefs').select('*').order('updated_at', { ascending: false }).limit(500), 'briefs'),
  ])
  const playbookIds = [...new Set(cts.map((c) => c.playbook_id).filter((x): x is string => Boolean(x)))]
  const [angles, concepts, items, overrides] = playbookIds.length
    ? await Promise.all([
        list<Angle>(db.from('mkt_angles').select('*').in('playbook_id', playbookIds).eq('archived', false).order('priority'), 'angles'),
        list<Concept>(db.from('mkt_concepts').select('*').in('playbook_id', playbookIds).eq('archived', false).order('code'), 'concepts'),
        list<PlaybookItem>(db.from('mkt_playbook_items').select('*').in('playbook_id', playbookIds).eq('archived', false).order('sort'), 'items'),
        list<Override>(db.from('mkt_client_overrides').select('*').eq('entity_type', 'concept').in('client_treatment_id', cts.map((c) => c.id)), 'overrides'),
      ])
    : [[], [], [], []]
  const conceptIds = concepts.map((c) => c.id)
  const [links, hooks] = conceptIds.length
    ? await Promise.all([
        list<ConceptAngle>(db.from('mkt_concept_angles').select('*').in('concept_id', conceptIds), 'concept angles'),
        list<Hook>(db.from('mkt_hooks').select('*').in('concept_id', conceptIds).eq('archived', false).order('short_code'), 'hooks'),
      ])
    : [[], []]

  const treatmentOf = new Map(treatments.map((t) => [t.id, t]))
  const clientOf = new Map(clients.map((c) => [c.id, c]))
  const conceptOf = new Map(concepts.map((c) => [c.id, c]))
  const liveAngles = new Set(angles.map((a) => a.id))

  const playbooks: Record<string, BuilderPlaybook> = {}
  for (const playbookId of playbookIds) {
    const treatmentId = cts.find((c) => c.playbook_id === playbookId)!.treatment_id
    const of = (kind: PlaybookItem['kind']): BuilderItem[] => items.filter((i) => i.playbook_id === playbookId && i.kind === kind).map((i) => ({ code: i.code, title: i.title, body: i.body }))
    playbooks[playbookId] = {
      treatmentCode: treatmentOf.get(treatmentId)?.code ?? '',
      angles: angles.filter((a) => a.playbook_id === playbookId).map((a) => ({ id: a.id, code: a.code, title: a.title, motivation: a.motivation })),
      concepts: concepts.filter((c) => c.playbook_id === playbookId).map((c) => ({
        id: c.id, code: c.code, title: c.title, idea: c.idea, visual: c.visual, cta: c.cta, headline: c.headline,
        formats: c.formats, awareness: c.awareness, personas: c.personas, motivations: c.motivations, objections: c.objections,
        clientId: c.client_id, needsReview: c.review_state === 'needs_review',
        // The home angle first, so a concept chosen on its own brings that one.
        angleIds: links.filter((l) => l.concept_id === c.id && liveAngles.has(l.angle_id)).sort((a, b) => Number(b.is_primary) - Number(a.is_primary)).map((l) => l.angle_id),
        hooks: hooks.filter((h) => h.concept_id === c.id).map((h) => ({ id: h.id, shortCode: h.short_code, text: h.text })),
      })),
      items: { persona: of('persona'), motivation: of('motivation'), objection: of('objection'), visual_direction: of('visual_direction') },
    }
  }

  const awarenessOf = (s: string | undefined): number | null => {
    const n = Number(/^(\d)/.exec(s ?? '')?.[1])
    return n >= 1 && n <= 5 ? n : null
  }
  const builderClients: BuilderClient[] = clients.map((client) => ({
    id: client.id, code: client.code, name: client.name,
    treatments: cts.filter((ct) => ct.client_id === client.id).map((ct) => {
      const mine = overrides.filter((o) => o.client_treatment_id === ct.id)
      return {
        id: ct.id, treatmentId: ct.treatment_id, code: treatmentOf.get(ct.treatment_id)?.code ?? '', name: treatmentOf.get(ct.treatment_id)?.name ?? 'Treatment',
        playbookId: ct.playbook_id, playbookVersion: ct.playbook_version,
        applicability: Object.fromEntries(concepts.filter((c) => c.playbook_id === ct.playbook_id && (!c.client_id || c.client_id === client.id))
          .map((c) => [c.id, applicability(c, client, mine.find((o) => o.entity_id === c.id))])),
      }
    }),
    offers: offers.filter((o) => o.client_id === client.id).map((o) => ({ id: o.id, title: o.title, status: o.status, version: o.version, treatmentId: o.treatment_id })),
    // Read back out of the saved brief, in the form buildBrief wrote it, so the comparison is like with like.
    existing: briefs.filter((b) => b.client_id === client.id && b.status !== 'archived').map((b): DiversitySubject => ({
      id: b.id, label: b.code,
      motivation: b.content.motivation || null, persona: firstLine(b.content.persona), awareness: awarenessOf(b.content.awareness),
      message: b.content.core_message || null, offer: b.offer_id ? firstLine(b.content.offer) : null,
      hook: b.content.hook || null, visual: b.content.visual || null, format: b.content.format || null,
    })),
  }))

  // Where the builder starts when a link brought a client and a concept with it.
  const wanted = clients.find((c) => c.code === (q.client ?? '').toUpperCase())
  const wantedConcept = q.concept ? conceptOf.get(q.concept) : undefined
  const wantedTreatment = wanted && wantedConcept ? cts.find((ct) => ct.client_id === wanted.id && ct.playbook_id === wantedConcept.playbook_id) : undefined
  const initial = { clientId: wanted?.id, treatmentId: wantedTreatment?.id, conceptId: wantedTreatment ? wantedConcept?.id : undefined }

  const status = STATUSES.find((s) => s === q.status)
  const shown = briefs
    .filter((b) => (!wanted || b.client_id === wanted.id) && (status ? b.status === status : b.status !== 'archived'))
    .slice(0, 40)

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Creative Studio"
        lead="A brief is one execution for one client: a concept, a hook, a format and an offer, with the client's brand and claims pulled in from its configuration. Briefs are assembled from records; a person edits and approves them."
        crumbs={[['Marketing OS', '/marketing']]}
        actions={<><a href="#builder" className={BUTTON_PRIMARY}>New brief</a><Link href="/marketing/library" className={BUTTON}>Creative library</Link></>}
      />
      <Notice error={q.error} ok={q.ok} />

      <Panel title="Recent briefs" note={status ? undefined : 'Archived briefs are hidden unless you filter for them.'}>
        <form method="get" className="mb-3 flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
            Client
            <select name="client" defaultValue={wanted?.code ?? ''} className={`${INPUT} sm:w-56`}>
              <option value="">All clients</option>
              {clients.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
            Status
            <select name="status" defaultValue={status ?? ''} className={`${INPUT} sm:w-44`}>
              <option value="">Open (not archived)</option>
              {STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
            </select>
          </label>
          <button type="submit" className={BUTTON}>Filter</button>
          {wanted || status ? <Link href="/marketing/studio" className={`${LINK} pb-1.5 text-xs`}>Clear</Link> : null}
        </form>
        {shown.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead>
                <tr><th className={TH}>Code</th><th className={TH}>Client</th><th className={TH}>Concept</th><th className={TH}>Format</th><th className={TH}>Status</th><th className={TH}>Version</th><th className={TH}>Updated</th></tr>
              </thead>
              <tbody>
                {shown.map((b) => {
                  const concept = b.concept_id ? conceptOf.get(b.concept_id) : undefined
                  return (
                    <tr key={b.id}>
                      <td className={TD}><Link href={`/marketing/studio/${b.id}`} className={`${LINK} break-all font-mono text-xs`}>{b.code}</Link></td>
                      <td className={TD}>{clientOf.get(b.client_id)?.name ?? '—'}</td>
                      <td className={TD}>{concept ? <><span className={CODE}>{concept.code}</span> {concept.title}</> : b.title}</td>
                      <td className={`${TD} whitespace-nowrap`}>{FORMATS[b.format]?.label ?? b.format}</td>
                      <td className={TD}><StatusTag status={b.status} /></td>
                      <td className={`${TD} tabular-nums`}>v{b.version}</td>
                      <td className={`${TD} whitespace-nowrap text-[var(--color-muted)]`}>{fmtWhen(b.updated_at)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty action={<a href="#builder" className={BUTTON_PRIMARY}>Build the first brief</a>}>
            {wanted || status ? 'No brief matches this filter.' : 'No briefs yet. A brief turns a playbook concept into instructions for one client’s creative.'}
          </Empty>
        )}
      </Panel>

      <Panel id="builder" title="Build a brief" note="Each choice narrows the next. Nothing is saved until you create the brief.">
        {can('write') ? (
          <StudioBuilder key={`${initial.clientId ?? ''}:${initial.conceptId ?? ''}`} clients={builderClients} playbooks={playbooks} initial={initial} canApprove={can('approve')} />
        ) : (
          <p className="text-sm text-[var(--color-muted)]">Your role can read briefs but not create them.</p>
        )}
      </Panel>
    </div>
  )
}

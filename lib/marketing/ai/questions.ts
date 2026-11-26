import { addDays, loadClientPerformance, type ClientPerformance } from '../funnel'
import { loadMatrix } from '../matrix'
import { fmtCount, fmtMoney, fmtRate } from '../metrics'
import { list, must, type Db } from '../service'
import { OPERATIONAL_LABELS, type Ad, type Asset, type Brief, type Client, type Concept, type Experiment, type Hook, type Offer, type Opportunity, type Report, type Settings, type Task, type Treatment } from '../types'
import type { ContextBlock, Ref } from './context'

/**
 * Retrieval for the questions the agency asks the strategist most, one
 * function per question. Each reads authorised records with the caller's own
 * client (row level security decides), and returns the same ContextBlock the
 * other tools do: compact data for a model, sentences for a person, the
 * records it came from, what is missing, and a short list of next steps that
 * follow from rules, not from a model.
 *
 * Two rules hold throughout. Where data does not exist (no CRM link, no
 * delivery on file) the block says so instead of showing a zero. And every
 * rate names what it is a share of and is withheld below the sample size the
 * Settings ask for.
 *
 * Titles and names are typed by people (or imported), so every block that
 * carries them is marked untrusted and is delimited when given to a model.
 */

const cut = (text: string | null | undefined, n: number): string => {
  const s = (text ?? '').replace(/\s+/g, ' ').trim()
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const block = (tool: string, title: string, trusted: boolean, data: unknown, lines: string[], refs: Ref[], missing: string[] = [], next: string[] = []): ContextBlock => ({ tool, title, trusted, data, lines, refs, missing, next })
const daysSince = (iso: string | null | undefined, today: string): number => (iso ? Math.max(0, Math.floor((Date.parse(`${today}T23:59:59Z`) - Date.parse(iso)) / 86_400_000)) : 0)

/** How many rows any one tool reads. A question is answered from a page of records, not from a table scan. */
const CAP = 200

type Select = ReturnType<ReturnType<Db['from']>['select']>
/** Narrow a query to one client when there is one. */
const forClient = (q: Select, clientId?: string | null): Select => (clientId ? q.eq('client_id', clientId) : q)
/** How many clients a cross-client performance question loads figures for. Each is one funnel call. */
const MAX_CLIENTS = 15

interface Scope { client: Client | null; clients: Client[]; byId: Map<string, Client>; unknown: string | null }

async function scope(db: Db, clientCode?: string | null): Promise<Scope> {
  const all = await list<Client>(db.from('mkt_clients').select('*').order('name').limit(CAP), 'clients')
  const live = all.filter((c) => c.status !== 'archived')
  const client = clientCode ? all.find((c) => c.code === clientCode) ?? null : null
  return { client, clients: client ? [client] : live, byId: new Map(all.map((c) => [c.id, c])), unknown: clientCode && !client ? clientCode : null }
}
const codeOf = (s: Scope, id: string | null | undefined) => (id ? s.byId.get(id)?.code ?? '?' : 'master')
const clientRef = (c: Pick<Client, 'id' | 'code' | 'name'>, label?: string): Ref => ({ kind: 'client', id: c.id, ref: c.code, label: label ?? `${c.code} ${c.name}` })
const forWhom = (s: Scope) => (s.client ? ` for ${s.client.code}` : ' across clients')

async function settings(db: Db): Promise<Settings | null> {
  return (await must(db.from('mkt_settings').select('*').eq('id', true).maybeSingle(), 'settings')) as unknown as Settings | null
}
const threshold = (s: Settings | null, key: string, fallback: number): number => {
  const v = Number(s?.thresholds?.[key])
  return Number.isFinite(v) && v >= 0 ? v : fallback
}

async function conceptsById(db: Db, ids: (string | null | undefined)[]): Promise<Map<string, Pick<Concept, 'id' | 'code' | 'title' | 'playbook_id'>>> {
  const wanted = [...new Set(ids.filter((x): x is string => Boolean(x)))].slice(0, CAP)
  if (!wanted.length) return new Map()
  const rows = await list<Pick<Concept, 'id' | 'code' | 'title' | 'playbook_id'>>(db.from('mkt_concepts').select('id, code, title, playbook_id').in('id', wanted), 'concepts')
  return new Map(rows.map((c) => [c.id, c]))
}

// ---------------------------------------------------- (a) what are we testing
export async function testingNow(db: Db, today: string, clientCode?: string | null): Promise<ContextBlock> {
  const s = await scope(db, clientCode)
  if (s.unknown) return block('testing_now', `Testing ${s.unknown}`, true, null, [], [], [`There is no client with the code ${s.unknown}.`])
  const base = db.from('mkt_experiments').select('*').in('status', ['planned', 'running', 'in_review'])
  const rows = await list<Experiment>((s.client ? base.eq('client_id', s.client.id) : base).order('updated_at', { ascending: false }).limit(CAP), 'experiments')
  const concepts = await conceptsById(db, rows.map((e) => e.concept_id))
  const perClient = s.clients.map((c) => ({ client: c, experiments: rows.filter((e) => e.client_id === c.id) }))
  const describe = (e: Experiment) => {
    const concept = e.concept_id ? concepts.get(e.concept_id) : undefined
    const design = e.design === 'observational' ? 'observational, not an A/B test' : 'controlled'
    return `${codeOf(s, e.client_id)} "${cut(e.title, 90)}" (${e.category}, ${design}, ${e.status.replaceAll('_', ' ')})${concept ? ` on ${concept.code}` : ''}${e.review_date ? `, review ${e.review_date}` : ', no review date set'}.`
  }
  const idle = perClient.filter((p) => !p.experiments.length && p.client.status === 'active')
  const lines = [
    ...perClient.filter((p) => p.experiments.length).map((p) => {
      const by = (st: string) => p.experiments.filter((e) => e.status === st).length
      return `${p.client.code} ${p.client.name}: ${by('running')} running, ${by('planned')} planned, ${by('in_review')} awaiting evaluation.`
    }),
    ...rows.slice(0, 20).map(describe),
  ]
  const missing: string[] = []
  if (!rows.length) missing.push(`No experiment is planned, running or awaiting evaluation${forWhom(s)}.`)
  if (idle.length && !s.client) missing.push(`Nothing is being tested for ${idle.length} active client${idle.length === 1 ? '' : 's'}: ${idle.slice(0, 10).map((p) => p.client.code).join(', ')}.`)
  const next = [
    ...idle.slice(0, 3).map((p) => `Plan an experiment for ${p.client.code}: nothing is being tested there.`),
    ...rows.filter((e) => e.status === 'running' && !e.review_date).slice(0, 3).map((e) => `Set a review date on "${cut(e.title, 60)}" (${codeOf(s, e.client_id)}): it is running with none, so nobody will be reminded to evaluate it.`),
  ]
  return block('testing_now', `What is being tested${forWhom(s)}`, false, {
    clients: perClient.map((p) => ({
      client: p.client.code,
      experiments: p.experiments.map((e) => ({ id: e.id, title: cut(e.title, 120), category: e.category, design: e.design, status: e.status, concept: e.concept_id ? concepts.get(e.concept_id)?.code ?? null : null, start_date: e.start_date, review_date: e.review_date })),
    })),
  }, lines, [
    ...rows.slice(0, 12).map((e) => ({ kind: 'experiment', id: e.id, label: `${codeOf(s, e.client_id)} ${cut(e.title, 50)}` })),
    ...(s.client ? [clientRef(s.client)] : []),
  ], missing, next)
}

// ------------------------------------------- (b) angles that have not been tested
export async function untestedAngles(db: Db, today: string, clientCode?: string | null, treatmentCode?: string | null): Promise<ContextBlock> {
  const s = await scope(db, clientCode)
  if (s.unknown) return block('untested_angles', `Untested angles ${s.unknown}`, true, null, [], [], [`There is no client with the code ${s.unknown}.`])
  const treatment = treatmentCode ? ((await must(db.from('mkt_treatments').select('*').eq('code', treatmentCode).maybeSingle(), 'treatment')) as unknown as Treatment | null) : null
  if (treatmentCode && !treatment) return block('untested_angles', `Untested angles ${treatmentCode}`, true, null, [], [], [`There is no treatment with the code ${treatmentCode}.`])
  const matrix = await loadMatrix(db, { clientId: s.client?.id, treatmentId: treatment?.id }, today)
  const rows = matrix.treatments.flatMap((t) => t.angles.map((a) => {
    const cols = t.columns.map((col) => ({ client: col.client, cell: a.cells[col.client.id] })).filter((x) => x.cell && x.cell.applicability !== 'not_applicable')
    const untested = cols.filter((x) => x.cell.evidence === 'untested')
    return {
      treatment: t.treatment.code, angle: a.angle.code, id: a.angle.id, title: a.angle.title, priority: a.angle.priority,
      // An angle's own cell carries no reason; the reason is its concepts' (the fact they need verified).
      untested_at: untested.map((x) => ({
        client: x.client.code, operational: x.cell.operational, applicability: x.cell.applicability,
        reason: x.cell.applicabilityReason ?? a.concepts.map((c) => c.cells[x.client.id]).find((c) => c?.applicability === 'requires_review' && c.applicabilityReason)?.applicabilityReason ?? null,
      })),
      tested_at: cols.filter((x) => x.cell.evidence !== 'untested').map((x) => x.client.code),
      clients: cols.length,
    }
  })).filter((r) => r.untested_at.length)
  const lines = s.client
    ? rows.map((r) => {
      const u = r.untested_at[0]
      return `${r.angle} "${cut(r.title, 70)}" (priority ${r.priority}): never tested for ${s.client!.code}; ${OPERATIONAL_LABELS[u.operational]}${u.applicability === 'requires_review' ? `; requires review${u.reason ? ` (${u.reason})` : ''}` : ''}.`
    })
    : rows.map((r) => `${r.angle} "${cut(r.title, 70)}": untested at ${r.untested_at.length} of ${r.clients} client${r.clients === 1 ? '' : 's'} (${r.untested_at.map((u) => u.client).join(', ')})${r.tested_at.length ? `; tested at ${r.tested_at.join(', ')}` : ''}.`)
  const missing: string[] = []
  if (!matrix.treatments.length) missing.push(`No client${s.client ? ` ${s.client.code}` : ''} has ${treatment ? `${treatment.code} ` : 'a treatment '}assigned with a playbook, so there are no angles to check.`)
  else if (!rows.length) missing.push(`Every applicable angle${treatment ? ` of ${treatment.code}` : ''} has been tested at least once${forWhom(s)}.`)
  const next = s.client
    ? rows.filter((r) => r.untested_at[0].applicability === 'applicable').slice(0, 2).map((r) => {
        // An angle already running has not been tested until someone evaluates it: the step is an experiment, not a plan.
        const running = ['published', 'active_delivery'].includes(r.untested_at[0].operational)
        return running
          ? `Set up an experiment for ${r.angle} "${cut(r.title, 50)}" for ${s.client!.code}: it is already running and nothing evaluates it.`
          : `Plan ${r.angle} "${cut(r.title, 50)}" for ${s.client!.code}: highest-priority applicable angle never tested.`
      })
    : rows.slice(0, 3).map((r) => `${r.angle} is untested at ${r.untested_at.map((u) => u.client).join(', ')}.`)
  return block('untested_angles', `Angles never tested${treatment ? ` (${treatment.code})` : ''}${forWhom(s)}`, false, { treatment: treatment?.code ?? null, angles: rows.map(({ id: _id, ...r }) => r) }, lines,
    [...rows.slice(0, 15).map((r) => ({ kind: 'angle', id: r.id, ref: r.angle, label: r.angle })), ...(s.client ? [clientRef(s.client)] : [])], missing, next)
}

// -------------------------------------------------- (c) creatives in production
export async function creativesInProduction(db: Db, today: string, clientCode?: string | null): Promise<ContextBlock> {
  const s = await scope(db, clientCode)
  if (s.unknown) return block('in_production', `In production ${s.unknown}`, true, null, [], [], [`There is no client with the code ${s.unknown}.`])
  const only = (q: Select) => forClient(q, s.client?.id)
  const [making, done, briefs] = await Promise.all([
    list<Asset>(only(db.from('mkt_assets').select('*').in('status', ['draft', 'revision_requested'])).order('updated_at', { ascending: false }).limit(CAP), 'assets'),
    list<Asset>(only(db.from('mkt_assets').select('*').in('status', ['approved', 'ready'])).order('updated_at', { ascending: false }).limit(CAP), 'assets'),
    list<Brief>(only(db.from('mkt_briefs').select('*').eq('status', 'approved')).order('updated_at', { ascending: false }).limit(CAP), 'briefs'),
  ])
  const withAsset = new Set((await list<Pick<Asset, 'brief_id' | 'status'>>(only(db.from('mkt_assets').select('brief_id, status')).limit(1000), 'assets')).filter((a) => a.status !== 'archived').map((a) => a.brief_id))
  const unmade = briefs.filter((b) => !withAsset.has(b.id))
  // A finished creative stays "in production" until delivery of an ad that carries it is observed.
  const doneIds = done.map((a) => a.id)
  const ads = doneIds.length ? await list<Pick<Ad, 'asset_id' | 'delivery_status' | 'publication_status'>>(db.from('mkt_ads').select('asset_id, delivery_status, publication_status').in('asset_id', doneIds), 'ads') : []
  const delivering = new Set(ads.filter((a) => a.delivery_status === 'delivering').map((a) => a.asset_id))
  const waiting = done.filter((a) => !delivering.has(a.id))
  const label = (a: Asset) => a.code ?? cut(a.title, 60)
  const lines = [
    `${plural(making.length, 'creative')} being made${forWhom(s)}, ${plural(unmade.length, 'approved brief')} with no creative yet, ${plural(waiting.length, 'finished creative')} with no delivery observed.`,
    ...making.slice(0, 15).map((a) => `Creative ${label(a)} (${codeOf(s, a.client_id)}): ${a.status === 'revision_requested' ? 'revision requested' : 'draft'}${a.source === 'generated' ? `, generated${a.provider ? ` with ${a.provider}` : ''}` : ''}, ${plural(daysSince(a.updated_at, today), 'day')} since last change.`),
    ...unmade.slice(0, 10).map((b) => `Brief ${b.code} (${codeOf(s, b.client_id)}): approved, no creative uploaded.`),
    ...waiting.slice(0, 10).map((a) => `Creative ${label(a)} (${codeOf(s, a.client_id)}): ${a.status}, no linked ad has been seen delivering.`),
  ]
  const missing = making.length + unmade.length + waiting.length ? [] : [`Nothing is in production${forWhom(s)}.`]
  const next = [
    ...making.filter((a) => a.status === 'revision_requested').slice(0, 3).map((a) => `Revise ${label(a)}: a reviewer asked for changes.`),
    ...unmade.slice(0, 2).map((b) => `Produce a creative for brief ${b.code}: it is approved and nothing has been made.`),
    ...(waiting.length ? [`Publish or link the ${plural(waiting.length, 'finished creative')} that no delivering ad carries yet, or archive what will not run.`] : []),
  ]
  return block('in_production', `Creatives in production${forWhom(s)}`, false, {
    being_made: making.map((a) => ({ client: codeOf(s, a.client_id), code: a.code, title: cut(a.title, 100), status: a.status, source: a.source, days_since_change: daysSince(a.updated_at, today) })),
    approved_briefs_without_creative: unmade.map((b) => ({ client: codeOf(s, b.client_id), code: b.code, format: b.format })),
    finished_not_delivering: waiting.map((a) => ({ client: codeOf(s, a.client_id), code: a.code, title: cut(a.title, 100), status: a.status })),
  }, lines, [
    ...making.slice(0, 10).map((a) => ({ kind: 'asset', id: a.id, label: label(a) })),
    ...unmade.slice(0, 6).map((b) => ({ kind: 'brief', id: b.id, label: b.code })),
    ...waiting.slice(0, 6).map((a) => ({ kind: 'asset', id: a.id, label: label(a) })),
  ], missing, next)
}

// ------------------------------------------------- (d) waiting for approval
export interface Waiting { kind: 'asset' | 'brief' | 'offer' | 'campaign' | 'report'; id: string; client_id: string | null; label: string; days: number }

/** Everything whose next step is somebody with the approve permission saying yes or no. */
export async function waitingForApproval(db: Db, today: string, clientId?: string | null): Promise<Waiting[]> {
  const only = (q: Select) => forClient(q, clientId)
  const [assets, briefs, offers, campaigns, reports] = await Promise.all([
    list<Asset>(only(db.from('mkt_assets').select('*').eq('status', 'in_review')).order('updated_at').limit(CAP), 'assets'),
    list<Brief>(only(db.from('mkt_briefs').select('*').eq('status', 'in_review')).order('updated_at').limit(CAP), 'briefs'),
    list<Offer>(only(db.from('mkt_offers').select('*').eq('status', 'in_review')).order('updated_at').limit(CAP), 'offers'),
    list<{ id: string; client_id: string; name: string; updated_at: string }>(only(db.from('mkt_campaigns').select('*').eq('status', 'awaiting_approval')).order('updated_at').limit(CAP), 'campaigns'),
    list<Report>(only(db.from('mkt_reports').select('*').eq('status', 'in_review')).order('updated_at').limit(CAP), 'reports'),
  ])
  return [
    ...assets.map((a) => ({ kind: 'asset' as const, id: a.id, client_id: a.client_id, label: `Creative ${a.code ?? cut(a.title, 60)}`, days: daysSince(a.updated_at, today) })),
    ...briefs.map((b) => ({ kind: 'brief' as const, id: b.id, client_id: b.client_id, label: `Brief ${b.code}`, days: daysSince(b.updated_at, today) })),
    ...offers.map((o) => ({ kind: 'offer' as const, id: o.id, client_id: o.client_id, label: `Offer "${cut(o.title, 60)}"`, days: daysSince(o.updated_at, today) })),
    ...campaigns.map((c) => ({ kind: 'campaign' as const, id: c.id, client_id: c.client_id, label: `Campaign "${cut(c.name, 60)}"`, days: daysSince(c.updated_at, today) })),
    ...reports.map((r) => ({ kind: 'report' as const, id: r.id, client_id: r.client_id, label: `Report "${cut(r.title, 60)}"`, days: daysSince(r.updated_at, today) })),
  ].sort((a, b) => b.days - a.days)
}

export async function awaitingApproval(db: Db, today: string, clientCode?: string | null): Promise<ContextBlock> {
  const s = await scope(db, clientCode)
  if (s.unknown) return block('awaiting_approval', `Awaiting approval ${s.unknown}`, true, null, [], [], [`There is no client with the code ${s.unknown}.`])
  const rows = await waitingForApproval(db, today, s.client?.id)
  const creatives = rows.filter((r) => r.kind === 'asset')
  const count = (k: Waiting['kind']) => rows.filter((r) => r.kind === k).length
  const lines = [
    `${plural(creatives.length, 'creative')} awaiting approval${forWhom(s)}; also ${plural(count('brief'), 'brief')}, ${plural(count('offer'), 'offer')}, ${plural(count('campaign'), 'campaign plan')} and ${plural(count('report'), 'report')}.`,
    ...rows.slice(0, 20).map((r) => `${r.label} (${codeOf(s, r.client_id)}): waiting ${plural(r.days, 'day')}.`),
  ]
  const offerClient = (r: Waiting) => s.byId.get(r.client_id ?? '')?.code ?? ''
  return block('awaiting_approval', `Awaiting approval${forWhom(s)}`, false,
    rows.map((r) => ({ kind: r.kind, client: codeOf(s, r.client_id), label: r.label, days_waiting: r.days })), lines,
    rows.slice(0, 15).map((r) => ({ kind: r.kind, id: r.id, ref: r.kind === 'offer' ? offerClient(r) : undefined, label: r.label })),
    rows.length ? [] : [`Nothing is awaiting approval${forWhom(s)}.`],
    rows.slice(0, 3).map((r) => `Review ${r.label} (${codeOf(s, r.client_id)}): it has waited ${plural(r.days, 'day')}. Approving needs the approve permission.`))
}

// ----------------------------------------------------- (e) what to produce next
export interface NextConcept { concept: string; id: string; title: string; angle: string; treatment: string; priority: number; elsewhere: number; needs_verified: string | null; starter: boolean }

export async function produceNext(db: Db, today: string, clientCode?: string | null, perClient = 5): Promise<ContextBlock> {
  const s = await scope(db, clientCode)
  if (s.unknown) return block('produce_next', `Produce next ${s.unknown}`, true, null, [], [], [`There is no client with the code ${s.unknown}.`])
  // Evidence elsewhere needs every client's cells, so the whole matrix is read and the client filter is applied below.
  const matrix = await loadMatrix(db, {}, today)
  const wanted = new Set(s.clients.map((c) => c.id))
  const out = new Map<string, { client: Client; concepts: NextConcept[]; held: number; notApplicable: number }>()
  for (const t of matrix.treatments) {
    for (const col of t.columns.filter((c) => wanted.has(c.client.id))) {
      const entry = out.get(col.client.id) ?? { client: col.client, concepts: [], held: 0, notApplicable: 0 }
      out.set(col.client.id, entry)
      for (const a of t.angles) {
        for (const x of a.concepts.filter((c) => c.primary)) {
          const cell = x.cells[col.client.id]
          if (!cell || cell.operational !== 'not_planned') continue
          if (cell.applicability === 'not_applicable') { entry.notApplicable++; continue }
          const needsFact = cell.applicability === 'requires_review' && (cell.applicabilityReason ?? '').startsWith('Needs verified')
          // Held for review: a person said so, or it is a draft from a model, an import or research that nobody has reviewed.
          const unreviewedDraft = x.concept.review_state !== 'reviewed' && ['ai_draft', 'import', 'research'].includes(x.concept.origin)
          if ((cell.applicability === 'requires_review' && !needsFact) || unreviewedDraft) { entry.held++; continue }
          const elsewhere = Object.entries(x.cells).filter(([id, c]) => id !== col.client.id && (c.evidence === 'promising' || c.evidence === 'validated')).length
          entry.concepts.push({
            concept: x.concept.code, id: x.concept.id, title: x.concept.title, angle: a.angle.code, treatment: t.treatment.code, priority: a.angle.priority,
            elsewhere, needs_verified: needsFact ? cell.applicabilityReason!.replace(/^Needs verified:\s*/, '') : null, starter: x.concept.review_state !== 'reviewed',
          })
        }
      }
    }
  }
  const ranked = [...out.values()].map((e) => ({
    ...e,
    // Promising evidence at other clinics first, then the playbook's own priority. A concept that needs an unverified fact goes after those that do not.
    concepts: e.concepts.sort((a, b) => Number(Boolean(a.needs_verified)) - Number(Boolean(b.needs_verified)) || b.elsewhere - a.elsewhere || a.priority - b.priority || a.concept.localeCompare(b.concept)).slice(0, perClient),
  })).sort((a, b) => a.client.name.localeCompare(b.client.name))
  const describe = (c: NextConcept, client: string) => `${client}: ${c.concept} "${cut(c.title, 60)}" (angle ${c.angle}, priority ${c.priority})${c.elsewhere ? `; promising or validated at ${plural(c.elsewhere, 'other client')}` : ''}${c.needs_verified ? `; NEEDS VERIFIED ${c.needs_verified} before it can run` : ''}${c.starter ? '; starter content, not yet reviewed' : ''}.`
  const lines = ranked.flatMap((e) => [
    `${e.client.code}: ${plural(e.concepts.length, 'candidate')} shown; ${e.held} held for review and ${e.notApplicable} not applicable were left out.`,
    ...e.concepts.map((c) => describe(c, e.client.code)),
  ])
  const missing: string[] = []
  if (!ranked.length) missing.push(`No client${s.client ? ` ${s.client.code}` : ''} has a treatment with a playbook assigned, so there is nothing to choose from.`)
  for (const e of ranked.filter((x) => !x.concepts.length)) missing.push(`${e.client.code}: every applicable concept is already planned, made or tested.`)
  const next = ranked.flatMap((e) => {
    const first = e.concepts.find((c) => !c.needs_verified)
    const gated = e.concepts.find((c) => c.needs_verified)
    return [
      ...(first ? [`Brief ${first.concept} for ${e.client.code}${first.elsewhere ? ': it has promising evidence elsewhere' : ': it is the highest-priority angle not yet planned'}.`] : []),
      ...(gated ? [`Verify with ${e.client.code} (${gated.needs_verified}) before briefing ${gated.concept}.`] : []),
    ]
  }).slice(0, 6)
  return block('produce_next', `What to produce next${forWhom(s)}`, false, {
    clients: ranked.map((e) => ({ client: e.client.code, held_for_review: e.held, not_applicable: e.notApplicable, concepts: e.concepts.map(({ id: _id, ...c }) => c) })),
  }, lines, [
    ...ranked.flatMap((e) => e.concepts.slice(0, 3).map((c) => ({ kind: 'concept', id: c.id, ref: c.concept, label: c.concept }))).slice(0, 15),
    ...(s.client ? [clientRef(s.client)] : []),
  ], missing, next)
}

// --------------------------------------------- (f) experiments that need review
export async function experimentsForReview(db: Db, today: string, clientCode?: string | null): Promise<ContextBlock> {
  const s = await scope(db, clientCode)
  if (s.unknown) return block('experiments_review', `Experiments ${s.unknown}`, true, null, [], [], [`There is no client with the code ${s.unknown}.`])
  const base = db.from('mkt_experiments').select('*').in('status', ['planned', 'running', 'in_review'])
  const rows = await list<Experiment>((s.client ? base.eq('client_id', s.client.id) : base).order('review_date').limit(CAP), 'experiments')
  const due = rows.map((e) => ({
    e,
    reason: e.status === 'in_review' ? 'awaiting evaluation'
      : e.review_date && e.review_date <= today ? `review date ${e.review_date} has ${e.review_date === today ? 'arrived' : 'passed'}`
      : e.status === 'running' && !e.review_date ? 'running with no review date'
      : null,
  })).filter((x): x is { e: Experiment; reason: string } => x.reason !== null)
  return block('experiments_review', `Experiments that need review${forWhom(s)}`, false,
    due.map(({ e, reason }) => ({ id: e.id, client: codeOf(s, e.client_id), title: cut(e.title, 120), status: e.status, design: e.design, review_date: e.review_date, reason })),
    [`${plural(due.length, 'experiment')} need${due.length === 1 ? 's' : ''} review${forWhom(s)}.`, ...due.slice(0, 20).map(({ e, reason }) => `${codeOf(s, e.client_id)} "${cut(e.title, 80)}" (${e.status.replaceAll('_', ' ')}): ${reason}.`)],
    due.slice(0, 15).map(({ e }) => ({ kind: 'experiment', id: e.id, label: `${codeOf(s, e.client_id)} ${cut(e.title, 50)}` })),
    due.length ? [] : [`No experiment needs review${forWhom(s)}.`],
    due.slice(0, 3).map(({ e, reason }) => `Evaluate "${cut(e.title, 60)}" (${codeOf(s, e.client_id)}): ${reason}. Record the evidence status on the experiment page.`))
}

// ------------------------------------------ shared loader for (g) and (h)
async function performanceFor(db: Db, s: Scope, from: string, to: string): Promise<{ client: Client; p: ClientPerformance | null }[]> {
  const clients = s.clients.filter((c) => c.kind === 'clinic' || s.client).slice(0, MAX_CLIENTS)
  const out: { client: Client; p: ClientPerformance | null }[] = []
  // One client at a time: each is a funnel call, and a cross-client question should not open fifteen at once.
  for (const c of clients) {
    try {
      out.push({ client: c, p: await loadClientPerformance(db, c, from, to) })
    } catch {
      out.push({ client: c, p: null })
    }
  }
  return out
}

// --------------------------------------------- (g) insufficient delivery
export async function deliveryCheck(db: Db, today: string, clientCode?: string | null, days = 30): Promise<ContextBlock> {
  const s = await scope(db, clientCode)
  if (s.unknown) return block('delivery', `Delivery ${s.unknown}`, true, null, [], [], [`There is no client with the code ${s.unknown}.`])
  const from = addDays(today, -(days - 1))
  const st = await settings(db)
  const minImpressions = threshold(st, 'min_impressions_for_delivery', 1000)
  const all = await performanceFor(db, s, from, today)
  const missing: string[] = []
  const found: { client: string; campaign: string; id: string; impressions: number; spend: number; currency: string; why: string }[] = []
  for (const { client, p } of all) {
    if (!p) { missing.push(`${client.code}: delivery figures could not be read.`); continue }
    // "Expected to deliver" is read from the ads: a campaign whose ads are published. A plan that was never published is not under-delivering.
    const published = new Set(p.ads.filter((a) => a.ad.publication_status === 'published').map((a) => a.ad.campaign_id))
    const expected = p.campaigns.filter((c) => published.has(c.campaign.id))
    if (!expected.length) continue
    if (!p.rows.length) { missing.push(`${client.code}: no delivery data is on file for ${from} to ${today}, so delivery cannot be judged. This is unknown, not zero.`); continue }
    for (const c of expected) {
      if (c.delivery.impressions >= minImpressions) continue
      found.push({
        client: client.code, campaign: cut(c.campaign.name, 80), id: c.campaign.id, impressions: c.delivery.impressions, spend: c.delivery.spend, currency: client.currency,
        why: c.rows.length ? `${fmtCount(c.delivery.impressions)} impressions in the window, below the ${fmtCount(minImpressions)} the Settings ask for before delivery is judged` : 'published ads, and no delivery row recorded for it in the window',
      })
    }
  }
  return block('delivery', `Campaigns with insufficient delivery${forWhom(s)}, ${from} to ${today}`, false, {
    window: { from, to: today }, min_impressions_for_delivery: minImpressions,
    campaigns: found.map(({ id: _id, ...f }) => f), clients_checked: all.map((x) => x.client.code),
  }, [
    `${plural(found.length, 'campaign')} with published ads delivered below ${fmtCount(minImpressions)} impressions from ${from} to ${today} (${plural(all.length, 'client')} checked).`,
    ...found.slice(0, 20).map((f) => `${f.client} "${f.campaign}": ${f.why}; spend ${fmtMoney(f.spend, f.currency)}.`),
  ], [...found.slice(0, 15).map((f) => ({ kind: 'campaign', id: f.id, label: `${f.client} ${f.campaign}` })), ...(s.client ? [clientRef(s.client, `${s.client.code} performance`)] : [])],
  missing.length || found.length ? missing : [`No campaign with published ads is below the delivery threshold${forWhom(s)}.`],
  found.slice(0, 3).map((f) => `Check "${f.campaign}" (${f.client}) in Ads Manager: published but ${f.impressions ? 'barely delivering' : 'not delivering'}. Budget, audience size, review status or a paused ad set are the usual causes.`))
}

// --------------------------------------- (h) poor downstream conversion
interface Stage { stage: string; of: string; num: number; den: number; floor: number; min: number }

export function stages(o: { leads: number; qualified: number; booked: number; attended: number; won: number }, t: (k: string, d: number) => number): Stage[] {
  const minLeads = t('min_leads_for_quality', 10)
  return [
    { stage: 'qualification', of: 'qualified as a share of enquiries', num: o.qualified, den: o.leads, floor: t('low_qualification_rate', 0.3), min: minLeads },
    { stage: 'booking', of: 'booked as a share of enquiries', num: o.booked, den: o.leads, floor: t('low_booking_rate', 0.3), min: minLeads },
    { stage: 'attendance', of: 'attended as a share of booked consultations', num: o.attended, den: o.booked, floor: t('low_attendance_rate', 0.6), min: minLeads },
    { stage: 'acceptance', of: 'treatments as a share of attended consultations', num: o.won, den: o.attended, floor: t('low_acceptance_rate', 0.25), min: t('min_attended_for_validated', 5) },
  ]
}

export async function conversionCheck(db: Db, today: string, clientCode?: string | null, days = 90): Promise<ContextBlock> {
  const s = await scope(db, clientCode)
  if (s.unknown) return block('conversion', `Conversion ${s.unknown}`, true, null, [], [], [`There is no client with the code ${s.unknown}.`])
  const from = addDays(today, -(days - 1))
  const st = await settings(db)
  const t = (k: string, d: number) => threshold(st, k, d)
  const all = await performanceFor(db, s, from, today)
  const missing: string[] = []
  const poor: { client: string; campaign: string; id: string; stage: string; text: string }[] = []
  const tooFew: { client: string; campaign: string; id: string; leads: number; min: number }[] = []
  const lines: string[] = []
  for (const { client, p } of all) {
    if (!p) { missing.push(`${client.code}: CRM counts could not be read.`); continue }
    if (p.crm === 'not_linked') { missing.push(`${client.code}: no CRM is linked, so downstream conversion is unknown (not zero).`); continue }
    if (p.crm === 'unavailable' || !p.hasCrm) { missing.push(`${client.code}: the CRM counts could not be read for this window.`); continue }
    const unmatched = p.unattributed?.total.leads ?? 0
    if (unmatched) missing.push(`${client.code}: ${plural(unmatched, 'enquiry', 'enquiries')} could not be matched to a campaign and are in no campaign's figures.`)
    for (const c of p.campaigns) {
      const o = c.outcomes
      if (!o || !o.leads) continue
      const checks = stages(o, t)
      if (o.leads < checks[0].min) {
        tooFew.push({ client: client.code, campaign: cut(c.campaign.name, 80), id: c.campaign.id, leads: o.leads, min: checks[0].min })
        continue
      }
      // The first stage below its floor is where the funnel loses most; later stages are judged only on a sample big enough to say.
      const weak = checks.find((x) => x.den >= x.min && x.num / x.den < x.floor)
      const unsure = checks.filter((x) => x.den < x.min).map((x) => x.stage)
      if (weak) {
        poor.push({ client: client.code, campaign: cut(c.campaign.name, 80), id: c.campaign.id, stage: weak.stage, text: `${weak.num} of ${weak.den} (${fmtRate(weak.num / weak.den)}, ${weak.of}; the floor in Settings is ${fmtRate(weak.floor)})` })
      } else {
        lines.push(`${client.code} "${cut(c.campaign.name, 60)}": ${o.leads} enquiries, no stage below its floor${unsure.length ? `; too few to judge ${unsure.join(', ')}` : ''}.`)
      }
    }
  }
  const head = [
    `${plural(poor.length, 'campaign')} with poor downstream conversion${forWhom(s)}, for enquiries created ${from} to ${today}; ${tooFew.length} with too few enquiries to say.`,
    ...poor.map((x) => `${x.client} "${x.campaign}": poor at the ${x.stage} stage, ${x.text}.`),
    ...tooFew.map((x) => `${x.client} "${x.campaign}": too few enquiries to say (${x.leads}, the minimum in Settings is ${x.min}).`),
  ]
  const advice: Record<string, string> = {
    qualification: 'review the message, the offer and the qualification questions before judging the ads',
    booking: 'look at the speed and persistence of follow-up before changing creatives',
    attendance: 'look at reminders and at what patients expect from the visit',
    acceptance: 'look at offer alignment, clinical suitability and the consultation itself',
  }
  return block('conversion', `Downstream conversion by campaign${forWhom(s)}, enquiries created ${from} to ${today}`, false, {
    window: { from, to: today }, note: 'Counts only, from mkt_funnel. A campaign line counts the enquiries matched to it by identifier.',
    thresholds: { min_leads_for_quality: t('min_leads_for_quality', 10), min_attended_for_validated: t('min_attended_for_validated', 5) },
    poor: poor.map(({ id: _id, ...x }) => x), too_few_to_say: tooFew.map(({ id: _id, ...x }) => x),
  }, [...head, ...lines.slice(0, 10)],
  [...[...poor, ...tooFew].slice(0, 15).map((x) => ({ kind: 'campaign', id: x.id, label: `${x.client} ${x.campaign}` })), ...(s.client ? [clientRef(s.client, `${s.client.code} performance`)] : [])],
  missing.length || poor.length || tooFew.length || lines.length ? missing : [`No campaign has CRM-matched enquiries in this window${forWhom(s)}.`],
  poor.slice(0, 3).map((x) => `${x.client} "${x.campaign}": ${advice[x.stage]}.`))
}

// --------------------------------------------- (i) repeated concepts and hooks
export async function repetition(db: Db, clientCode?: string | null): Promise<ContextBlock> {
  const s = await scope(db, clientCode)
  if (s.unknown) return block('repetition', `Repetition ${s.unknown}`, true, null, [], [], [`There is no client with the code ${s.unknown}.`])
  const st = await settings(db)
  const perClientMax = threshold(st, 'repeat_live_executions', 4)
  const acrossMax = threshold(st, 'repeat_across_clients', 3)
  // Live execution: an ad that is published. Whether it is delivering is a separate fact and is counted beside it.
  const base = db.from('mkt_ads').select('*').eq('publication_status', 'published')
  const ads = await list<Ad>((s.client ? base.eq('client_id', s.client.id) : base).limit(2000), 'ads')
  const concepts = await conceptsById(db, ads.map((a) => a.concept_id))
  const hookIds = [...new Set(ads.map((a) => a.hook_id).filter((x): x is string => Boolean(x)))].slice(0, CAP)
  const hooks = hookIds.length ? new Map((await list<Pick<Hook, 'id' | 'short_code' | 'concept_id'>>(db.from('mkt_hooks').select('id, short_code, concept_id').in('id', hookIds), 'hooks')).map((h) => [h.id, h])) : new Map<string, Pick<Hook, 'id' | 'short_code' | 'concept_id'>>()
  const hookConcepts = await conceptsById(db, [...hooks.values()].map((h) => h.concept_id))
  const hookCode = (id: string) => { const h = hooks.get(id); return h ? `${hookConcepts.get(h.concept_id)?.code ?? '?'}-${h.short_code}` : '?' }

  const tally = (key: (a: Ad) => string | null) => {
    const m = new Map<string, Ad[]>()
    for (const a of ads) { const k = key(a); if (k) m.set(k, [...(m.get(k) ?? []), a]) }
    return m
  }
  const within = (kind: 'concept' | 'hook') => [...tally((a) => { const id = kind === 'concept' ? a.concept_id : a.hook_id; return id ? `${a.client_id}|${id}` : null })]
    .filter(([, list]) => list.length >= perClientMax)
    .map(([k, list]) => { const [clientId, id] = k.split('|'); return { kind, client: codeOf(s, clientId), id, code: kind === 'concept' ? concepts.get(id)?.code ?? '?' : hookCode(id), live: list.length, delivering: list.filter((a) => a.delivery_status === 'delivering').length } })
  const across = (kind: 'concept' | 'hook') => [...tally((a) => (kind === 'concept' ? a.concept_id : a.hook_id))]
    .map(([id, list]) => ({ kind, id, code: kind === 'concept' ? concepts.get(id)?.code ?? '?' : hookCode(id), clients: [...new Set(list.map((a) => codeOf(s, a.client_id)))], live: list.length }))
    .filter((x) => x.clients.length >= acrossMax)
  const local = [...within('concept'), ...within('hook')].sort((a, b) => b.live - a.live)
  const wide = s.client ? [] : [...across('concept'), ...across('hook')].sort((a, b) => b.clients.length - a.clients.length)
  const unlinked = ads.filter((a) => !a.concept_id).length
  const missing: string[] = []
  if (!ads.length) missing.push(`No published ads are on file${forWhom(s)}, so there is nothing to compare. Publication status comes from an import, a sync or a person.`)
  if (unlinked) missing.push(`${plural(unlinked, 'published ad')} ${unlinked === 1 ? 'is' : 'are'} not linked to a concept and could not be counted.`)
  return block('repetition', `Concepts and hooks repeated across live executions${forWhom(s)}`, true, {
    thresholds: { repeat_live_executions: perClientMax, repeat_across_clients: acrossMax, note: 'Agency planning heuristics, set in Settings thresholds; not a Meta rule.' },
    within_client: local.map(({ id: _id, ...x }) => x), across_clients: wide.map(({ id: _id, ...x }) => x), published_ads: ads.length,
  }, [
    `${plural(ads.length, 'published ad')} checked${forWhom(s)}; threshold ${perClientMax} live executions of one concept or hook for a client${s.client ? '' : `, and ${acrossMax} clients for the same one across clients`}.`,
    ...local.map((x) => `${x.client}: ${x.kind} ${x.code} is in ${x.live} published ads (${x.delivering} seen delivering).`),
    ...wide.map((x) => `${x.kind} ${x.code} is live at ${x.clients.length} clients (${x.clients.join(', ')}), ${plural(x.live, 'published ad')}.`),
  ], [...local, ...wide].filter((x) => x.kind === 'concept').slice(0, 12).map((x) => ({ kind: 'concept', id: x.id, ref: x.code, label: x.code })),
  missing.length || local.length || wide.length ? missing : [`No concept or hook is above the repetition threshold${forWhom(s)}.`],
  local.slice(0, 3).map((x) => `${x.client}: brief a different concept or angle beside ${x.code}; ${x.live} live executions of one idea give the delivery system little to choose between.`))
}

// -------------------------------------------------- (j) next actions per client
export async function nextActions(db: Db, today: string, clientCode?: string | null): Promise<ContextBlock> {
  const s = await scope(db, clientCode)
  if (s.unknown) return block('next_actions', `Next actions ${s.unknown}`, true, null, [], [], [`There is no client with the code ${s.unknown}.`])
  const only = (q: Select) => forClient(q, s.client?.id)
  const [opps, experiments, campaigns, tasks, waiting] = await Promise.all([
    list<Opportunity>(only(db.from('mkt_opportunities').select('*').eq('status', 'open')).order('score', { ascending: false }).limit(CAP), 'opportunities'),
    list<Experiment>(only(db.from('mkt_experiments').select('*').in('status', ['planned', 'running', 'in_review'])).lt('review_date', today).limit(CAP), 'experiments'),
    list<{ id: string; client_id: string; name: string; status: string; review_date: string | null }>(only(db.from('mkt_campaigns').select('*')).lt('review_date', today).limit(CAP), 'campaigns'),
    list<Task>(only(db.from('mkt_tasks').select('*').in('status', ['todo', 'doing', 'in_review'])).lt('due_date', today).order('due_date').limit(CAP), 'tasks'),
    waitingForApproval(db, today, s.client?.id),
  ])
  // A review date matters once a campaign is approved or out at the platform; a draft's is only a plan.
  const liveCampaigns = campaigns.filter((c) => ['approved', 'ready', 'published', 'paused'].includes(c.status))
  type Item = { client_id: string | null; rank: number; text: string; ref: Ref }
  const items: Item[] = [
    ...waiting.map((w) => ({ client_id: w.client_id, rank: 1, text: `Approve or return ${w.label} (waiting ${plural(w.days, 'day')}).`, ref: { kind: w.kind, id: w.id, label: w.label } })),
    ...experiments.map((e) => ({ client_id: e.client_id, rank: 2, text: `Evaluate experiment "${cut(e.title, 60)}": review date ${e.review_date} has passed.`, ref: { kind: 'experiment', id: e.id, label: cut(e.title, 50) } })),
    ...liveCampaigns.map((c) => ({ client_id: c.client_id, rank: 2, text: `Review campaign "${cut(c.name, 60)}": review date ${c.review_date} has passed.`, ref: { kind: 'campaign', id: c.id, label: cut(c.name, 50) } })),
    ...opps.map((o) => ({ client_id: o.client_id, rank: 3, text: `Opportunity (rule-based, score ${o.score}): ${cut(o.title, 120)}`, ref: { kind: 'opportunity', id: o.id, label: 'Open opportunities' } })),
    ...tasks.map((t) => ({ client_id: t.client_id, rank: 4, text: `Overdue task "${cut(t.title, 60)}" (due ${t.due_date}).`, ref: { kind: 'task', id: t.id, label: cut(t.title, 50) } })),
  ]
  const groups = [...new Set(items.map((i) => i.client_id ?? ''))].map((id) => ({
    client: id ? s.byId.get(id) ?? null : null,
    items: items.filter((i) => (i.client_id ?? '') === id).sort((a, b) => a.rank - b.rank).slice(0, 8),
  })).sort((a, b) => (a.client?.name ?? '~').localeCompare(b.client?.name ?? '~'))
  const name = (c: Client | null) => (c ? c.code : 'Agency-wide')
  const seen = new Set<string>()
  return block('next_actions', `Most relevant next actions${forWhom(s)}`, false, {
    clients: groups.map((g) => ({ client: name(g.client), actions: g.items.map((i) => i.text) })),
    counts: { approvals_waiting: waiting.length, overdue_experiments: experiments.length, overdue_campaign_reviews: liveCampaigns.length, open_opportunities: opps.length, overdue_tasks: tasks.length },
  }, groups.flatMap((g) => [`${name(g.client)}:`, ...g.items.map((i) => `  ${i.text}`)]),
  groups.flatMap((g) => g.items.map((i) => i.ref)).filter((r) => (seen.has(`${r.kind}:${r.id}`) ? false : (seen.add(`${r.kind}:${r.id}`), true))).slice(0, 20),
  items.length ? [] : [`Nothing is waiting: no approvals, overdue reviews, open opportunities or overdue tasks${forWhom(s)}.`],
  groups.map((g) => g.items[0] ? `${name(g.client)}: ${g.items[0].text}` : '').filter(Boolean).slice(0, 6))
}

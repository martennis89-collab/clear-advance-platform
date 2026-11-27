import { conceptsForBudget } from './economics'
import { loadMatrix } from './matrix'
import { list, log, must, type Db } from './service'
import { awarenessCoverage } from './status'
import type { Asset, Campaign, Client, Experiment, Opportunity, Playbook, Research, Settings, Task } from './types'

/**
 * The opportunity engine: things worth doing that nobody has asked for yet.
 *
 * Rules over current records, not a model. Each opportunity says what it is,
 * why it was raised and what it was raised from, and has a stable key so that
 * recomputing does not raise it twice or resurrect one a person dismissed.
 * A person dismisses, defers, approves or turns it into a task; nothing here
 * acts on its own.
 *
 * Score = relevance + evidence + urgency, each 0-30, minus effort. It orders
 * the list. It is not a forecast of impact.
 */

export interface Candidate {
  dedupe_key: string
  client_id: string | null
  kind: string
  title: string
  reasoning: string
  evidence: Record<string, unknown>
  href: string | null
  score: number
}

export async function computeOpportunities(db: Db, today = new Date().toISOString()): Promise<Candidate[]> {
  const out: Candidate[] = []
  const day = today.slice(0, 10)
  const [matrix, settingsRow, playbooks, assets, experiments, campaigns, research, clients] = await Promise.all([
    loadMatrix(db, {}, today),
    must(db.from('mkt_settings').select('*').eq('id', true).maybeSingle(), 'settings'),
    list<Playbook>(db.from('mkt_playbooks').select('*'), 'playbooks'),
    list<Asset>(db.from('mkt_assets').select('id, client_id, title, status, updated_at, rights_confirmed').in('status', ['in_review', 'draft', 'revision_requested']), 'assets'),
    list<Experiment>(db.from('mkt_experiments').select('id, client_id, title, status, review_date').in('status', ['running', 'in_review', 'planned']), 'experiments'),
    list<Campaign>(db.from('mkt_campaigns').select('id, client_id, name, status, review_date').in('status', ['published', 'approved', 'ready']), 'campaigns'),
    list<Research>(db.from('mkt_research').select('id, status, created_at').eq('status', 'unreviewed'), 'research'),
    list<Client>(db.from('mkt_clients').select('*'), 'clients'),
  ])
  const settings = settingsRow as unknown as Settings

  for (const t of matrix.treatments) {
    for (const col of t.columns) {
      const { client, ct } = col
      const base = `/marketing/clients/${client.code}`
      // A concept that serves two angles is one concept: counted once, under the first angle it appears in.
      const cells = t.angles.flatMap((a) => a.concepts.map((c) => ({ angle: a.angle, concept: c.concept, cell: c.cells[client.id] })))
        .filter((x, i, all) => x.cell && all.findIndex((y) => y.concept.id === x.concept.id) === i)

      // Angles nobody has touched for this client, most important first.
      const untouched = t.angles.filter((a) => a.cells[client.id]?.applicability !== 'not_applicable' && a.cells[client.id]?.operational === 'not_planned' && a.cells[client.id]?.evidence === 'untested')
      for (const a of untouched.slice(0, 3)) {
        out.push({
          dedupe_key: `untested-angle:${ct.id}:${a.angle.id}`, client_id: client.id, kind: 'untested_angle',
          title: `${client.name}: ${a.angle.code} "${a.angle.title}" has never been planned or tested`,
          reasoning: `No brief, creative, ad or experiment exists for any of its ${a.concepts.length} concepts for this client.`,
          evidence: { angle: a.angle.code, concepts: a.concepts.length },
          href: `/marketing/matrix?treatment=${t.treatment.code}&client=${client.code}`,
          score: 45 - Math.min(a.angle.priority / 10, 20),
        })
      }

      // Concepts that did well elsewhere and have not been tried here. Aggregate evidence only.
      for (const a of t.angles) {
        for (const c of a.concepts) {
          const here = c.cells[client.id]
          if (!here || here.applicability === 'not_applicable' || here.operational !== 'not_planned') continue
          const elsewhere = Object.entries(c.cells).filter(([id, cell]) => id !== client.id && (cell.evidence === 'promising' || cell.evidence === 'validated'))
          if (!elsewhere.length) continue
          out.push({
            dedupe_key: `proven-elsewhere:${ct.id}:${c.concept.id}`, client_id: client.id, kind: 'proven_elsewhere',
            title: `${client.name}: ${c.concept.code} "${c.concept.title}" has ${elsewhere.some(([, x]) => x.evidence === 'validated') ? 'validated' : 'promising'} evidence at ${elsewhere.length} other client${elsewhere.length > 1 ? 's' : ''}`,
            reasoning: 'It has not been planned for this client. Another clinic\'s result is a reason to test it here, not a prediction: market, offer and follow-up differ.',
            evidence: { concept: c.concept.code, clients_with_evidence: elsewhere.length },
            href: `/marketing/studio?client=${client.code}&concept=${c.concept.id}`, score: 60,
          })
        }
      }

      // Awareness concentration among what is actually running.
      const coverage = awarenessCoverage(cells.map((x) => ({ awareness: x.concept.awareness, active: x.cell.operational === 'active_delivery' || x.cell.operational === 'published' })))
      const active = coverage.reduce((n, l) => n + l.active, 0)
      const empty = coverage.filter((l) => l.active === 0 && l.total > 0)
      if (active >= 3 && empty.length >= 2) {
        out.push({
          dedupe_key: `awareness-gap:${ct.id}:${empty.map((l) => l.level).join('')}`, client_id: client.id, kind: 'awareness_gap',
          title: `${client.name}: nothing running for awareness level${empty.length > 1 ? 's' : ''} ${empty.map((l) => l.level).join(', ')}`,
          reasoning: 'Every running creative speaks to the same stages of awareness. This is a gap in the portfolio, not a reason to split the campaign.',
          evidence: { coverage }, href: `${base}?tab=matrix`, score: 35,
        })
      }

      // Too few or too many concepts running for the budget, by the agency's own table.
      const budget = Number(ct.monthly_budget ?? client.monthly_budget ?? 0)
      const range = conceptsForBudget(budget, settings.budget_heuristics ?? [])
      const running = cells.filter((x) => x.cell.operational === 'active_delivery').length
      if (range && running > 0 && (running < range.min || running > range.max)) {
        out.push({
          dedupe_key: `budget-concepts:${ct.id}:${running < range.min ? 'low' : 'high'}`, client_id: client.id, kind: 'budget_fit',
          title: `${client.name}: ${running} concept${running === 1 ? '' : 's'} delivering on about ${budget}/month (planning range ${range.min}-${range.max})`,
          reasoning: running < range.min ? 'Fewer distinct concepts than the budget can give delivery to.' : 'More concepts than this budget can give meaningful delivery to; several will never be judged.',
          evidence: { running, budget, range }, href: `${base}?tab=campaigns`, score: 30,
        })
      }

      // Evidence that has aged.
      for (const x of cells.filter((x) => x.cell.evidence === 'needs_retesting').slice(0, 2)) {
        out.push({
          dedupe_key: `stale-evidence:${ct.id}:${x.concept.id}`, client_id: client.id, kind: 'stale_evidence',
          title: `${client.name}: evidence for ${x.concept.code} is older than ${matrix.staleDays} days`,
          reasoning: 'It was promising or validated when last evaluated and nothing has been run since.',
          evidence: { last_tested: x.cell.lastTested }, href: `/marketing/testing?client=${client.code}`, score: 25,
        })
      }

      // A newer playbook version the client has not reviewed.
      const playbook = playbooks.find((p) => p.id === ct.playbook_id)
      if (playbook && playbook.published_version > ct.playbook_version) {
        out.push({
          dedupe_key: `playbook-update:${ct.id}:${playbook.published_version}`, client_id: client.id, kind: 'playbook_update',
          title: `${client.name}: ${t.treatment.name} playbook v${playbook.published_version} is published (client is on v${ct.playbook_version})`,
          reasoning: 'Review what changed and accept it for this client. Existing briefs and experiments keep the version they were written against.',
          evidence: { from: ct.playbook_version, to: playbook.published_version }, href: `${base}?tab=treatments`, score: 40,
        })
      }
    }
  }

  for (const client of clients.filter((c) => c.status !== 'archived')) {
    const missing = ['tone', 'colors', 'logo_note'].filter((k) => !client.brand?.[k])
    if (missing.length) {
      out.push({
        dedupe_key: `brand-incomplete:${client.id}`, client_id: client.id, kind: 'missing_brand',
        title: `${client.name}: brand profile is incomplete`,
        reasoning: 'Briefs for this client are generated without brand requirements until it is filled in.',
        evidence: { missing }, href: `/marketing/clients/${client.code}?tab=profile`, score: 50,
      })
    }
    if (!client.commercial_confirmed && (client.retainer !== null || client.fee_per_booking !== null)) {
      out.push({
        dedupe_key: `commercial-unconfirmed:${client.id}`, client_id: client.id, kind: 'unconfirmed_terms',
        title: `${client.name}: commercial terms are recorded but not confirmed`,
        reasoning: 'Economics and reports use these figures. Confirm them before they are relied on.',
        evidence: {}, href: `/marketing/clients/${client.code}?tab=profile`, score: 42,
      })
    }
  }

  const clientName = new Map(clients.map((c) => [c.id, c.name]))
  for (const a of assets.filter((a) => a.status === 'in_review' && (Date.parse(today) - Date.parse(a.updated_at)) / 86_400_000 > 3)) {
    out.push({
      dedupe_key: `review-waiting:${a.id}`, client_id: a.client_id, kind: 'production_bottleneck',
      title: `${clientName.get(a.client_id ?? '') ?? 'Master'}: "${a.title}" has waited more than 3 days for review`,
      reasoning: 'A creative that is made and not reviewed is the cheapest delay to remove.', evidence: { since: a.updated_at }, href: `/marketing/library/${a.id}`, score: 55,
    })
  }
  for (const e of experiments.filter((e) => e.status !== 'planned' && e.review_date && e.review_date < day)) {
    out.push({
      dedupe_key: `experiment-overdue:${e.id}`, client_id: e.client_id, kind: 'stale_experiment',
      title: `${clientName.get(e.client_id) ?? ''}: experiment "${e.title}" is past its review date`,
      reasoning: 'An experiment that is never evaluated teaches nothing and leaves its concept at "insufficient data".', evidence: { review_date: e.review_date }, href: `/marketing/testing/${e.id}`, score: 58,
    })
  }
  for (const c of campaigns.filter((c) => c.status === 'published' && c.review_date && c.review_date < day)) {
    out.push({
      dedupe_key: `campaign-review:${c.id}:${c.review_date}`, client_id: c.client_id, kind: 'campaign_review',
      title: `${clientName.get(c.client_id) ?? ''}: campaign "${c.name}" is past its review date`,
      reasoning: 'Review delivery and the CRM outcomes for its enquiries.', evidence: { review_date: c.review_date }, href: `/marketing/campaigns/${c.id}`, score: 48,
    })
  }
  if (research.length >= 5) {
    out.push({
      dedupe_key: `research-unreviewed:${Math.floor(research.length / 5)}`, client_id: null, kind: 'unreviewed_research',
      title: `${research.length} research records have not been reviewed`, reasoning: 'Saved advertisements are only useful once someone has read what the idea behind them is.',
      evidence: { count: research.length }, href: '/marketing/research?status=unreviewed', score: 20,
    })
  }
  return out.sort((a, b) => b.score - a.score)
}

/**
 * Bring the stored list in line with what the rules say now. New ones are
 * added; open ones that no longer hold are marked resolved; anything a person
 * dismissed, approved or converted is left exactly as they left it. A deferred
 * one reopens when its date has passed.
 */
export async function refreshOpportunities(db: Db, today = new Date().toISOString(), actor: 'user' | 'automation' = 'user'): Promise<{ added: number; resolved: number; open: number }> {
  const candidates = await computeOpportunities(db, today)
  const existing = await list<Opportunity>(db.from('mkt_opportunities').select('*').eq('origin', 'rules'), 'opportunities')
  const known = new Map(existing.map((o) => [o.dedupe_key, o]))
  const live = new Set(candidates.map((c) => c.dedupe_key))
  let added = 0
  let resolved = 0
  for (const c of candidates) {
    const had = known.get(c.dedupe_key)
    if (!had) {
      const { error } = await db.from('mkt_opportunities').insert({ ...c, score: Math.round(c.score) })
      if (error && error.code !== '23505') throw new Error(`opportunity: ${error.message}`)
      if (!error) added++
    } else if (had.status === 'resolved' || (had.status === 'deferred' && had.defer_until && had.defer_until <= today.slice(0, 10))) {
      await must(db.from('mkt_opportunities').update({ status: 'open', defer_until: null, title: c.title, reasoning: c.reasoning, evidence: c.evidence, score: Math.round(c.score), updated_at: today }).eq('id', had.id).select(), 'reopen')
    } else if (had.status === 'open' && (had.title !== c.title || had.score !== Math.round(c.score))) {
      await must(db.from('mkt_opportunities').update({ title: c.title, reasoning: c.reasoning, evidence: c.evidence, score: Math.round(c.score), updated_at: today }).eq('id', had.id).select(), 'update')
    }
  }
  for (const o of existing.filter((o) => o.status === 'open' && !live.has(o.dedupe_key))) {
    await must(db.from('mkt_opportunities').update({ status: 'resolved', updated_at: today }).eq('id', o.id).select(), 'resolve')
    resolved++
  }
  if (added || resolved) await log(db, 'opportunities.refreshed', {}, { added, resolved }, actor)
  return { added, resolved, open: candidates.length }
}

/** Turn an opportunity into a task, once. */
export async function convertOpportunity(db: Db, id: string, assigneeId: string | null, userId: string): Promise<string> {
  const o = (await must(db.from('mkt_opportunities').select('*').eq('id', id).maybeSingle(), 'opportunity')) as unknown as Opportunity | null
  if (!o) throw new Error('opportunity not found')
  if (o.task_id) return o.task_id
  const { data, error } = await db.from('mkt_tasks').insert({
    client_id: o.client_id, title: o.title.slice(0, 200), body: o.reasoning, category: 'general', assignee_id: assigneeId, entity_type: 'opportunity', entity_id: o.id, dedupe_key: `opportunity:${o.id}`,
  }).select('id').single()
  let taskId = (data as { id: string } | null)?.id ?? null
  if (error) {
    if (error.code !== '23505') throw new Error(`task: ${error.message}`)
    const had = (await must(db.from('mkt_tasks').select('id').eq('dedupe_key', `opportunity:${o.id}`).maybeSingle(), 'task')) as Pick<Task, 'id'> | null
    taskId = had?.id ?? null
  }
  await must(db.from('mkt_opportunities').update({ status: 'converted', task_id: taskId, decided_by: userId }).eq('id', id).select(), 'opportunity')
  await log(db, 'opportunity.converted', { type: 'opportunity', id, clientId: o.client_id })
  return taskId!
}

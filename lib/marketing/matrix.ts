import { list, type Db } from './service'
import { summariseAngle, summariseConcept, type CellSummary, type ConceptRecords } from './status'
import type { Ad, Angle, Asset, Brief, Client, ClientTreatment, Concept, ConceptAngle, Experiment, Override, Playbook, Treatment } from './types'

/**
 * The creative coverage matrix: angles and concepts down, clients across.
 *
 * Every cell is computed from the records linked to that concept for that
 * client - briefs, assets, ads, experiments - by lib/marketing/status.ts.
 * Nothing in a cell is typed in, so the matrix cannot drift from what exists.
 */

export interface MatrixColumn { client: Client; ct: ClientTreatment }
export interface MatrixConcept { concept: Concept; primary: boolean; cells: Record<string, CellSummary> }
export interface MatrixAngle { angle: Angle; concepts: MatrixConcept[]; cells: Record<string, CellSummary> }
export interface MatrixTreatment { treatment: Treatment; playbook: Playbook; columns: MatrixColumn[]; angles: MatrixAngle[] }
export interface Matrix { treatments: MatrixTreatment[]; clients: Client[]; staleDays: number }

export interface MatrixFilter { treatmentId?: string; clientId?: string }

export async function loadMatrix(db: Db, filter: MatrixFilter = {}, today = new Date().toISOString()): Promise<Matrix> {
  const [treatments, playbooks, clients, cts, settings] = await Promise.all([
    list<Treatment>(db.from('mkt_treatments').select('*').eq('archived', false).order('sort'), 'treatments'),
    list<Playbook>(db.from('mkt_playbooks').select('*'), 'playbooks'),
    list<Client>(db.from('mkt_clients').select('*').order('name'), 'clients'),
    list<ClientTreatment>(db.from('mkt_client_treatments').select('*'), 'client treatments'),
    db.from('mkt_settings').select('thresholds').eq('id', true).maybeSingle(),
  ])
  const staleDays = Number((settings.data?.thresholds as Record<string, number> | undefined)?.stale_days ?? 60)
  const liveClients = clients.filter((c) => c.status !== 'archived' && (!filter.clientId || c.id === filter.clientId))
  const liveCts = cts.filter((ct) => ct.status !== 'archived' && liveClients.some((c) => c.id === ct.client_id))
  const wanted = treatments.filter((t) => (!filter.treatmentId || t.id === filter.treatmentId) && liveCts.some((ct) => ct.treatment_id === t.id))
  const playbookIds = playbooks.filter((p) => wanted.some((t) => t.id === p.treatment_id)).map((p) => p.id)
  if (!playbookIds.length) return { treatments: [], clients: liveClients, staleDays }

  const clientIds = liveClients.map((c) => c.id)
  const [angles, concepts] = await Promise.all([
    list<Angle>(db.from('mkt_angles').select('*').in('playbook_id', playbookIds).eq('archived', false).order('priority'), 'angles'),
    list<Concept>(db.from('mkt_concepts').select('*').in('playbook_id', playbookIds).eq('archived', false).order('code'), 'concepts'),
  ])
  const conceptIds = concepts.map((c) => c.id)
  const [links, overrides, briefs, assets, ads, experiments] = await Promise.all([
    conceptIds.length ? list<ConceptAngle>(db.from('mkt_concept_angles').select('*').in('concept_id', conceptIds), 'links') : Promise.resolve([]),
    list<Override>(db.from('mkt_client_overrides').select('*').in('client_treatment_id', liveCts.map((c) => c.id)).eq('entity_type', 'concept'), 'overrides'),
    list<Brief>(db.from('mkt_briefs').select('client_id, concept_id, status').in('client_id', clientIds), 'briefs'),
    list<Asset>(db.from('mkt_assets').select('id, client_id, concept_id, status').in('client_id', clientIds), 'assets'),
    list<Ad>(db.from('mkt_ads').select('client_id, concept_id, asset_id, publication_status, delivery_status, last_delivery_on').in('client_id', clientIds), 'ads'),
    list<Experiment>(db.from('mkt_experiments').select('id, client_id, concept_id, status, evidence_status, evaluated_at, review_date').in('client_id', clientIds), 'experiments'),
  ])

  const key = (clientId: string | null, conceptId: string | null) => `${clientId}:${conceptId}`
  const bucket = <T extends { client_id: string | null; concept_id: string | null }>(rows: T[]) => {
    const map = new Map<string, T[]>()
    for (const r of rows) {
      if (!r.concept_id) continue
      const k = key(r.client_id, r.concept_id)
      map.set(k, [...(map.get(k) ?? []), r])
    }
    return map
  }
  const byBrief = bucket(briefs)
  const byAsset = bucket(assets)
  const byAd = bucket(ads)
  // A concept that ran only as a comparison variant in someone else's test was
  // still tested. It took part, but the verdict was about the experiment's own
  // concept, so its participation counts as running while the test runs and as
  // "inconclusive" afterwards: never as untested, and never as that verdict.
  const variants = experiments.length
    ? await list<{ experiment_id: string; concept_id: string | null }>(db.from('mkt_experiment_variants').select('experiment_id, concept_id').in('experiment_id', experiments.map((e) => e.id)), 'variants')
    : []
  const experimentById = new Map(experiments.map((e) => [e.id, e]))
  const seenParticipation = new Set(experiments.map((e) => `${e.id}:${e.concept_id}`))
  const participations: Experiment[] = []
  for (const v of variants) {
    const e = experimentById.get(v.experiment_id)
    if (!e || !v.concept_id || seenParticipation.has(`${e.id}:${v.concept_id}`)) continue
    seenParticipation.add(`${e.id}:${v.concept_id}`)
    participations.push({ ...e, concept_id: v.concept_id, evidence_status: e.status === 'completed' && e.evidence_status ? 'inconclusive' : null })
  }
  const byExperiment = bucket([...experiments, ...participations])
  const overrideOf = new Map(overrides.map((o) => [`${o.client_treatment_id}:${o.entity_id}`, o]))

  const result: MatrixTreatment[] = []
  for (const treatment of wanted) {
    const playbook = playbooks.find((p) => p.treatment_id === treatment.id)
    if (!playbook) continue
    const columns = liveCts
      .filter((ct) => ct.treatment_id === treatment.id)
      .map((ct) => ({ client: liveClients.find((c) => c.id === ct.client_id)!, ct }))
      .sort((a, b) => a.client.name.localeCompare(b.client.name))
    const matrixAngles: MatrixAngle[] = angles.filter((a) => a.playbook_id === playbook.id).map((angle) => {
      const mine = links.filter((l) => l.angle_id === angle.id)
      const rows: MatrixConcept[] = mine
        .map((link) => ({ concept: concepts.find((c) => c.id === link.concept_id), primary: link.is_primary }))
        .filter((x): x is { concept: Concept; primary: boolean } => Boolean(x.concept))
        .map(({ concept, primary }) => {
          const cells: Record<string, CellSummary> = {}
          for (const col of columns) {
            // A concept one client's work produced is that client's only.
            if (concept.client_id && concept.client_id !== col.client.id) continue
            const k = key(col.client.id, concept.id)
            const override = overrideOf.get(`${col.ct.id}:${concept.id}`)
            const records: ConceptRecords = {
              briefs: byBrief.get(k) ?? [], assets: byAsset.get(k) ?? [], ads: byAd.get(k) ?? [], experiments: byExperiment.get(k) ?? [],
              planned: override?.fields?.planned === 'yes',
            }
            cells[col.client.id] = summariseConcept(concept, col.client, records, override, today, staleDays)
          }
          return { concept, primary, cells }
        })
        .sort((a, b) => a.concept.code.localeCompare(b.concept.code))
      const cells: Record<string, CellSummary> = {}
      for (const col of columns) {
        cells[col.client.id] = summariseAngle(rows.map((r) => r.cells[col.client.id]).filter((c): c is CellSummary => Boolean(c)))
      }
      return { angle, concepts: rows, cells }
    })
    result.push({ treatment, playbook, columns, angles: matrixAngles })
  }
  return { treatments: result, clients: liveClients, staleDays }
}

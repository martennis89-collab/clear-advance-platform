'use server'

import { getMarketingContext } from '@/lib/marketing/access'
import { run, text } from '@/lib/marketing/actions'
import { RECORD_KINDS, SPECS, mappingFromForm, type RecordKind } from '@/lib/marketing/imports'
import { applyRecordImport, loadRecordContext, planRecords, rollbackRecordImport, type AnyPlan } from '@/lib/marketing/import-records'
import { MarketingError, must, type Db } from '@/lib/marketing/service'
import { tableFromForm } from '@/lib/marketing/upload'
import { UUID } from '../campaigns/plan'
import { SKIP_LIMIT, type RecordPreview } from './types'

/**
 * Record imports in two steps a person takes, as the performance import is.
 * `previewRecordImport` reads the file and says exactly what would happen,
 * writing nothing. `confirmRecordImport` plans again from the same table with
 * the mapping that was previewed, against what is on file now, and only then
 * writes.
 */

const kindOf = (raw: string): RecordKind => {
  const kind = RECORD_KINDS.find((k) => k === raw)
  if (!kind) throw new MarketingError('That is not an import this workspace knows.')
  return kind
}

async function clientFor(db: Db, kind: RecordKind, raw: string): Promise<{ id: string; code: string } | null> {
  if (SPECS[kind].client === 'none') return null
  if (!raw) {
    if (SPECS[kind].client === 'required') throw new MarketingError('Choose the client these records belong to.')
    return null
  }
  if (!UUID.test(raw)) throw new MarketingError('Choose the client these records belong to.')
  const client = (await must(db.from('mkt_clients').select('id, code').eq('id', raw).maybeSingle(), 'client')) as { id: string; code: string } | null
  if (!client) throw new MarketingError('Choose the client these records belong to.')
  return client
}

function sampleOf(plan: AnyPlan): { header: string[]; rows: { line: number; cells: string[] }[] } {
  const d = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? '—' : String(v))
  const take = <T extends { line: number },>(rows: T[], cells: (r: T) => (string | number | null)[]) => rows.slice(0, 10).map((r) => ({ line: r.line, cells: cells(r).map(d) }))
  switch (plan.kind) {
    case 'campaigns': return {
      header: ['Campaign', 'Campaign id', 'Platform', 'Status at the platform', 'Recorded here as', 'Daily / monthly budget', 'Start'],
      rows: take(plan.rows, (r) => [r.name, r.externalId, r.platform, r.externalStatus, r.state === 'active' ? 'External, live at the platform' : 'External, paused', r.dailyBudget !== null ? `${r.dailyBudget} daily` : r.monthlyBudget !== null ? `${r.monthlyBudget} monthly` : null, r.startDate]),
    }
    case 'ads': return {
      header: ['Campaign', 'Ad set', 'Ad', 'Ad id', 'Status at the platform', 'Publication', 'Campaign on file'],
      rows: take(plan.rows, (r) => [r.campaign ?? r.campaignId, r.adset, r.name, r.externalId, r.externalStatus, r.publication, r.campaignRef ? 'yes' : 'created by this import']),
    }
    case 'creatives': return {
      header: ['Title', 'Kind', 'Format', 'Link', 'Provider / job', 'Concept', 'Needs classification'],
      rows: take(plan.rows, (r) => [r.title, r.kind, r.format, r.externalUrl, [r.provider, r.externalJobId].filter(Boolean).join(' / '), r.conceptId ? 'linked' : null, r.needsClassification]),
    }
    case 'research': return {
      header: ['Advertiser', 'Country', 'Platform', 'Library id', 'Headline or copy', 'First seen', 'Active'],
      rows: take(plan.rows, (r) => [r.advertiser, r.country, r.platform, r.external_ad_id, r.headline ?? r.copy?.slice(0, 80) ?? null, r.first_seen, r.active === null ? null : r.active ? 'yes' : 'no']),
    }
  }
}

function notesOf(plan: AnyPlan): string[] {
  if (plan.kind === 'ads' && plan.newCampaigns) return [`${plan.newCampaigns} campaign${plan.newCampaigns === 1 ? ' is' : 's are'} not on file and would be created as imported, external and paused.`]
  if (plan.kind === 'creatives' && plan.needsClassification) return [`${plan.needsClassification} creative${plan.needsClassification === 1 ? '' : 's'} would be imported without a concept and listed as needing classification.`]
  if (plan.kind === 'campaigns') {
    const live = plan.rows.filter((r) => r.state === 'active').length
    return live ? [`${live} campaign${live === 1 ? ' is' : 's are'} active at the platform. ${live === 1 ? 'It is' : 'They are'} recorded as externally live, not as approved here.`] : []
  }
  return []
}

/** The dry run. Returns what it found to the form that asked; changes nothing. */
export async function previewRecordImport(_previous: RecordPreview | null, form: FormData): Promise<RecordPreview> {
  const rawKind = text(form, 'kind')
  const kind = (RECORD_KINDS.find((k) => k === rawKind) ?? 'campaigns') as RecordKind
  const clientId = text(form, 'client_id')
  const blank: RecordPreview = {
    kind, clientId, filename: '', format: null, csv: '', header: [], mapping: {}, missing: [], unmapped: [], total: 0, ok: 0,
    skipped: [], skippedCount: 0, duplicates: 0, onFile: 0, notes: [], sampleHeader: [], sample: [],
  }
  const context = await getMarketingContext()
  if (typeof context === 'string' || !context.can('write')) return { ...blank, error: 'Your role does not allow importing.' }
  try {
    kindOf(rawKind)
    const client = await clientFor(context.db, kind, clientId)
    const { table, csv, filename, format } = await tableFromForm(form, { fallbackName: `${kind}.csv` })
    if (table.length < 2) return { ...blank, filename, error: 'The file has a header and no rows, or its first sheet is empty.' }
    const header = table[0].map((h) => h.trim())
    const mapping = mappingFromForm(SPECS[kind].fields, header, (n) => (form.has(n) ? text(form, n) : null)) ?? undefined
    const plan = planRecords(kind, table, mapping, await loadRecordContext(context.db, kind, client?.id ?? null))
    const sample = sampleOf(plan)
    return {
      kind, clientId: client?.id ?? '', filename, format, csv, header, mapping: plan.mapping, missing: plan.missing, unmapped: plan.unmapped,
      total: plan.total, ok: plan.rows.length, skipped: plan.skipped.slice(0, SKIP_LIMIT), skippedCount: plan.skipped.length,
      duplicates: plan.skipped.filter((s) => s.reason === 'duplicate').length, onFile: plan.skipped.filter((s) => s.reason === 'on_file').length,
      notes: notesOf(plan), sampleHeader: sample.header, sample: sample.rows,
    }
  } catch (err) {
    if (err instanceof MarketingError) return { ...blank, error: err.message }
    console.error('[marketing] record import preview failed', err instanceof Error ? err.message : err)
    return { ...blank, error: 'The file could not be read.' }
  }
}

export async function confirmRecordImport(form: FormData) {
  const known = RECORD_KINDS.find((k) => k === text(form, 'kind'))
  const back = known ? `/marketing/import/${known}` : '/marketing/import'
  await run(back, 'write', async ({ db }) => {
    const kind = kindOf(text(form, 'kind'))
    const client = await clientFor(db, kind, text(form, 'client_id'))
    const { table, filename } = await tableFromForm(form, { fallbackName: `${kind}.csv` })
    const header = (table[0] ?? []).map((h) => h.trim())
    // The mapping that was previewed, not whatever the selects say now: a changed select has to be checked again first.
    const mapping = mappingFromForm(SPECS[kind].fields, header, (n) => (form.has(n) ? text(form, n) : null), 'previewed_')
    if (!mapping) throw new MarketingError('Preview the file first.')
    const plan = planRecords(kind, table, mapping, await loadRecordContext(db, kind, client?.id ?? null))
    const result = await applyRecordImport(db, plan, client?.id ?? null, filename)
    const noun = { campaigns: 'campaign', ads: 'ad', creatives: 'creative', research: 'research record' }[kind]
    return {
      to: `${back}${client ? `?client=${client.code}` : ''}`,
      ok: `Imported ${result.created} ${noun}${result.created === 1 ? '' : 's'}.${kind === 'ads' && result.campaignsCreated ? ` ${result.campaignsCreated} campaign${result.campaignsCreated === 1 ? '' : 's'} created for them.` : ''}${result.skipped ? ` ${result.skipped} row${result.skipped === 1 ? '' : 's'} skipped; each is listed with its reason below.` : ''}${result.needsClassification ? ` ${result.needsClassification} need${result.needsClassification === 1 ? 's' : ''} a concept assigned.` : ''} It can be rolled back below.`,
    }
  })
}

export async function rollbackRecordImportAction(form: FormData) {
  const back = text(form, 'back')
  await run(back.startsWith('/marketing/import') || back.startsWith('/marketing/research') ? back : '/marketing/import', 'write', async ({ db }) => {
    const id = text(form, 'id')
    if (!UUID.test(id)) throw new MarketingError('That import does not exist.')
    const row = (await must(db.from('mkt_imports').select('id, kind').eq('id', id).maybeSingle(), 'import')) as { id: string; kind: string } | null
    if (!row || !RECORD_KINDS.includes(row.kind as RecordKind)) throw new MarketingError('That import does not exist.')
    const { kept } = await rollbackRecordImport(db, id)
    return { ok: `Rolled back: the records it added are removed.${kept ? ` ${kept} ${kept === 1 ? 'was' : 'were'} kept because ${kept === 1 ? 'it has' : 'they have'} been reviewed or used since.` : ''}` }
  })
}

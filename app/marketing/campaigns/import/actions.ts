'use server'

import { getMarketingContext } from '@/lib/marketing/access'
import { run, text } from '@/lib/marketing/actions'
import { PERFORMANCE_FIELDS, guessMapping, parseCsv, planPerformanceImport, type PerformanceField } from '@/lib/marketing/csv'
import { MarketingError, importPerformance, must, rollbackImport } from '@/lib/marketing/service'
import { tableFromForm } from '@/lib/marketing/upload'
import { UUID } from '../plan'
import { MAX_IMPORT_BYTES, type ImportPreview } from './types'

/**
 * Importing a performance export, in two steps a person takes.
 *
 * `previewImport` reads the file and says exactly what would happen. It writes
 * nothing: no import row, no campaign, no figure. `confirmImport` reads the
 * same text again with the same mapping and only then writes. The file is not
 * kept anywhere between the two; the browser carries it.
 */

const BACK = '/marketing/campaigns/import'

function mappingFrom(form: FormData, header: string[], prefix = 'map_'): Partial<Record<PerformanceField, number>> | null {
  if (!PERFORMANCE_FIELDS.some((f) => form.has(`${prefix}${f}`))) return null
  const mapping: Partial<Record<PerformanceField, number>> = {}
  for (const field of PERFORMANCE_FIELDS) {
    const raw = text(form, `${prefix}${field}`)
    const index = Number(raw)
    if (raw !== '' && Number.isInteger(index) && index >= 0 && index < header.length) mapping[field] = index
  }
  return mapping
}

// A CSV or an XLSX workbook. A workbook is read once here and carried on as CSV text, so the rest of the flow is the same for both.
async function readCsv(form: FormData): Promise<{ csv: string; filename: string }> {
  const { csv, filename } = await tableFromForm(form, { fallbackName: 'performance.csv', maxBytes: MAX_IMPORT_BYTES })
  return { csv, filename }
}

const EMPTY: Omit<ImportPreview, 'clientId' | 'filename' | 'csv'> = {
  header: [], mapping: {}, totalLines: 0, rows: 0, sample: [], errors: [], errorCount: 0, duplicates: 0, missing: [],
  firstDay: null, lastDay: null, spend: 0, campaigns: 0, ads: 0, campaignLevelRows: 0,
}

/** The dry run. Returns what it found to the form that asked; changes nothing. */
export async function previewImport(_previous: ImportPreview | null, form: FormData): Promise<ImportPreview> {
  const context = await getMarketingContext()
  const clientId = text(form, 'client_id')
  const blank = { ...EMPTY, clientId, filename: '', csv: '' }
  if (typeof context === 'string' || !context.can('write')) return { ...blank, error: 'Your role does not allow importing.' }
  if (!UUID.test(clientId)) return { ...blank, error: 'Choose the client these figures belong to.' }
  try {
    const { csv, filename } = await readCsv(form)
    const table = parseCsv(csv)
    if (table.length < 2) return { ...blank, filename, error: 'The file has a header and no rows, or could not be read as CSV.' }
    const header = table[0].map((h) => h.trim())
    const mapping = mappingFrom(form, header) ?? guessMapping(header)
    const plan = planPerformanceImport(table, mapping)
    const days = plan.rows.map((r) => r.day).sort()
    return {
      clientId, filename, csv, header, mapping,
      totalLines: table.length - 1,
      rows: plan.rows.length,
      sample: plan.rows.slice(0, 8),
      errors: plan.errors.slice(0, 100),
      errorCount: plan.errors.length,
      duplicates: plan.duplicates,
      missing: plan.missing,
      firstDay: days[0] ?? null,
      lastDay: days.at(-1) ?? null,
      spend: plan.rows.reduce((n, r) => n + r.spend, 0),
      campaigns: new Set(plan.rows.map((r) => r.campaignId ?? r.campaign ?? '')).size,
      ads: new Set(plan.rows.filter((r) => r.adId || r.ad).map((r) => r.adId ?? r.ad)).size,
      campaignLevelRows: plan.rows.filter((r) => !r.adId && !r.ad).length,
    }
  } catch (err) {
    if (err instanceof MarketingError) return { ...blank, error: err.message }
    console.error('[marketing] import preview failed', err instanceof Error ? err.message : err)
    return { ...blank, error: 'The file could not be read.' }
  }
}

export async function confirmImport(form: FormData) {
  await run(BACK, 'write', async ({ db }) => {
    const clientId = text(form, 'client_id')
    if (!UUID.test(clientId)) throw new MarketingError('Choose the client these figures belong to.')
    const client = (await must(db.from('mkt_clients').select('id, code').eq('id', clientId).maybeSingle(), 'client')) as { id: string; code: string } | null
    if (!client) throw new MarketingError('Choose the client these figures belong to.')
    const { csv, filename } = await readCsv(form)
    const table = parseCsv(csv)
    const header = (table[0] ?? []).map((h) => h.trim())
    // The mapping that was previewed, not whatever the selects say now: a changed select has to be checked again first.
    const mapping = mappingFrom(form, header, 'previewed_')
    if (!mapping) throw new MarketingError('Preview the file first.')
    const plan = planPerformanceImport(table, mapping)
    if (plan.missing.length) throw new MarketingError(`Nothing was imported: no column is mapped to ${plan.missing.join(', ')}.`)
    if (!plan.rows.length) throw new MarketingError('Nothing was imported: no row in the file could be read.')
    const result = await importPerformance(db, client.id, plan, filename)
    const s = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
    if (result.duplicateOf) {
      return { to: `${BACK}?client=${client.code}#import-${result.duplicateOf}`, ok: `This file is a duplicate of an import already on file for ${client.code}. Nothing was written.` }
    }
    return {
      to: `${BACK}?client=${client.code}`,
      ok: `Imported ${s(result.rows, 'row')}: ${result.inserted} new day${result.inserted === 1 ? '' : 's'}, ${result.updated} replaced, ${result.unchanged} unchanged; ${s(result.campaignsCreated, 'new campaign')}, ${s(result.adsCreated, 'new ad')}, ${s(result.errors, 'row')} skipped. What it replaced is kept: rolling it back restores it.`,
    }
  })
}

export async function rollbackPerformanceImport(form: FormData) {
  // 'write' to reach the action at all; the database decides the rest (the approve permission, or having run the import).
  await run(text(form, 'back').startsWith(BACK) ? text(form, 'back') : BACK, 'write', async ({ db }) => {
    const id = text(form, 'id')
    const row = (await must(db.from('mkt_imports').select('id, kind, status').eq('id', id).maybeSingle(), 'import')) as { id: string; kind: string; status: string } | null
    if (!row || row.kind !== 'performance') throw new MarketingError('That import does not exist.')
    if (row.status === 'rolled_back') throw new MarketingError('That import was already rolled back.')
    const result = await rollbackImport(db, id)
    const restored = result?.restored ?? 0
    const removed = result?.removed ?? 0
    const kept = result?.kept ?? 0
    return { ok: `Rolled back: ${restored} day${restored === 1 ? '' : 's'} restored to what was there before, ${removed} removed${kept ? `, ${kept} left as they are because a later import, a sync or a person has replaced them since` : ''}. Campaigns and ads it created are gone unless something now uses them.` }
  })
}

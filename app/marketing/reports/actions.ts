'use server'

import { date, run, text } from '@/lib/marketing/actions'
import { addDays } from '@/lib/marketing/funnel'
import { MarketingError, log, must, type Db } from '@/lib/marketing/service'
import type { Client, Report } from '@/lib/marketing/types'
import { uuidOrNull } from '../campaigns/plan'
import { COMMENTARY_FIELDS, buildReportContent } from './build'

/**
 * Reports are drafted, reviewed and approved here, and that is all. No action
 * in this file sends a report to anyone: it leaves the building when a person
 * prints it or exports it and sends it themselves.
 */

const LIST = '/marketing/reports'
const page = (id: string) => `${LIST}/${id}`
const KINDS = ['weekly', 'monthly', 'custom']

async function reportOf(db: Db, id: string): Promise<Report> {
  const row = (await must(db.from('mkt_reports').select('*').eq('id', id).maybeSingle(), 'report')) as unknown as Report | null
  if (!row) throw new MarketingError('That report does not exist.')
  return row
}

const month = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })

export async function generateReport(form: FormData) {
  await run(`${LIST}?new=1`, 'write', async ({ db }) => {
    const kind = text(form, 'kind')
    if (!KINDS.includes(kind)) throw new MarketingError('Choose weekly, monthly or custom.')
    const now = new Date().toISOString()
    const today = now.slice(0, 10)
    let from = date(form, 'period_from')
    let to = date(form, 'period_to')
    if (!from && !to) {
      // The last COMPLETE period: a report on a week that is still running would change under its reader.
      if (kind === 'weekly') { to = addDays(today, -1); from = addDays(to, -6) }
      else if (kind === 'monthly') { to = addDays(`${today.slice(0, 7)}-01`, -1); from = `${to.slice(0, 7)}-01` }
    }
    if (!from || !to) throw new MarketingError('Give both a first and a last day for the period.')
    if (to < from) throw new MarketingError('The period ends before it starts.')
    if (from > today) throw new MarketingError('That period has not started yet.')

    const clientId = uuidOrNull(text(form, 'client_id'))
    const client = clientId ? ((await must(db.from('mkt_clients').select('*').eq('id', clientId).maybeSingle(), 'client')) as unknown as Client | null) : null
    if (clientId && !client) throw new MarketingError('That client does not exist.')

    const content = await buildReportContent(db, client, from, to, now)
    const span = kind === 'monthly' && from.slice(0, 7) === to.slice(0, 7) ? month(from) : `${from} to ${to}`
    const title = text(form, 'title') || `${client ? client.name : 'All clients (internal)'}: ${kind} report, ${span}`
    const row = (await must(db.from('mkt_reports').insert({
      client_id: client?.id ?? null, kind: client ? kind : 'internal', title: title.slice(0, 200), period_from: from, period_to: to, content, commentary: {}, status: 'draft',
    }).select('id').single(), 'report')) as { id: string }
    await log(db, 'report.drafted', { type: 'report', id: row.id, clientId: client?.id ?? null }, { kind: client ? kind : 'internal', from, to, warnings: content.warnings.length })
    return { to: page(row.id), ok: 'Draft generated from the figures on file right now. It has not been sent to anyone.' }
  })
}

/** Read the figures again into a draft. An approved report keeps the figures it was approved with. */
export async function refreshReport(form: FormData) {
  const id = text(form, 'id')
  await run(page(id), 'write', async ({ db }) => {
    const report = await reportOf(db, id)
    if (report.status !== 'draft') throw new MarketingError('Only a draft can have its figures refreshed. Return the report to draft first.')
    const client = report.client_id ? ((await must(db.from('mkt_clients').select('*').eq('id', report.client_id).maybeSingle(), 'client')) as unknown as Client | null) : null
    if (report.client_id && !client) throw new MarketingError('The client of this report no longer exists.')
    const now = new Date().toISOString()
    const content = await buildReportContent(db, client, report.period_from, report.period_to, now)
    await must(db.from('mkt_reports').update({ content, updated_at: now }).eq('id', id).select(), 'report')
    await log(db, 'report.refreshed', { type: 'report', id, clientId: report.client_id }, { warnings: content.warnings.length })
    return { ok: 'Figures read again. The "data as of" time has moved to now.' }
  })
}

export async function saveCommentary(form: FormData) {
  const id = text(form, 'id')
  await run(`${page(id)}#commentary`, 'write', async ({ db }) => {
    const report = await reportOf(db, id)
    if (report.status === 'archived') throw new MarketingError('An archived report is not edited.')
    const commentary = Object.fromEntries([...COMMENTARY_FIELDS.map(([key]) => key), 'internal_notes'].map((key) => [key, text(form, key).slice(0, 6000)]))
    const title = text(form, 'title').slice(0, 200) || report.title
    // What was approved is what was read. Changing the words withdraws the approval.
    const reopened = report.status === 'approved' || report.status === 'in_review'
    await must(db.from('mkt_reports').update({
      commentary, title, updated_at: new Date().toISOString(), ...(reopened ? { status: 'draft', approved_by: null } : {}),
    }).eq('id', id).select(), 'report')
    await log(db, 'report.edited', { type: 'report', id, clientId: report.client_id }, { returned_to_draft: reopened, was: report.status })
    return { ok: reopened ? `Saved. The report was ${report.status.replace('_', ' ')} and is a draft again; it needs review and approval once more.` : 'Saved.' }
  })
}

const STEPS: Record<string, { from: Report['status'][]; to: Report['status']; permission: 'write' | 'approve'; ok: string }> = {
  review: { from: ['draft'], to: 'in_review', permission: 'write', ok: 'Sent for review.' },
  approve: { from: ['in_review', 'draft'], to: 'approved', permission: 'approve', ok: 'Approved. Nothing was sent: print or export it and send it yourself.' },
  draft: { from: ['in_review', 'approved', 'archived'], to: 'draft', permission: 'write', ok: 'Back to draft.' },
  archive: { from: ['draft', 'in_review', 'approved'], to: 'archived', permission: 'write', ok: 'Archived.' },
}

export async function setReportStatus(form: FormData) {
  const id = text(form, 'id')
  const step = STEPS[text(form, 'step')]
  await run(page(id), step?.permission ?? 'write', async ({ db, session }) => {
    if (!step) throw new MarketingError('Unknown step.')
    const report = await reportOf(db, id)
    if (!step.from.includes(report.status)) throw new MarketingError(`A report that is ${report.status.replace('_', ' ')} cannot take that step.`)
    if (step.to === 'approved' && report.client_id) {
      const missing = COMMENTARY_FIELDS.filter(([key]) => key !== 'summary' && !report.commentary?.[key]?.trim()).map(([, label]) => label.toLowerCase())
      if (missing.length) throw new MarketingError(`A client report is not approved with its commentary empty: ${missing.join(', ')}.`)
    }
    await must(db.from('mkt_reports').update({
      status: step.to, approved_by: step.to === 'approved' ? session.id : step.to === 'draft' ? null : report.approved_by, updated_at: new Date().toISOString(),
    }).eq('id', id).select(), 'report status')
    await log(db, `report.${step.to}`, { type: 'report', id, clientId: report.client_id }, { from: report.status })
    return { ok: step.ok }
  })
}

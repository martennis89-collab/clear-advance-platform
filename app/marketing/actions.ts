'use server'

import { date, run, text } from '@/lib/marketing/actions'
import { convertOpportunity, refreshOpportunities } from '@/lib/marketing/opportunities'
import { MarketingError, log, must } from '@/lib/marketing/service'
import type { Opportunity } from '@/lib/marketing/types'
import { sofiaToday } from './tasks/shared'

/**
 * What a person can do with an opportunity. The engine only ever suggests;
 * each of these is a person's decision, recorded with who made it, and the
 * engine leaves a decided opportunity exactly as it was left.
 */

const BACK = '/marketing#opportunities'

export async function refreshOpportunityList() {
  await run(BACK, 'write', async ({ db }) => {
    const result = await refreshOpportunities(db)
    // The engine records a refresh only when something changed. "Last refreshed" on the page means the last time anyone looked, so a refresh that found nothing new is recorded here.
    if (!result.added && !result.resolved) await log(db, 'opportunities.refreshed', {}, { added: 0, resolved: 0 })
    return { ok: `Opportunities refreshed: ${result.added} new, ${result.resolved} no longer apply.` }
  })
}

export async function convertOpportunityToTask(form: FormData) {
  await run(BACK, 'write', async ({ db, session }) => {
    const id = text(form, 'id')
    if (!id) throw new MarketingError('That opportunity was not found.')
    const taskId = await convertOpportunity(db, id, session.id, session.id)
    return { to: `/marketing/tasks?task=${taskId}`, ok: 'Task created from the opportunity and assigned to you.' }
  })
}

async function decide(form: FormData, status: Opportunity['status'], extra: Record<string, unknown>, action: string, ok: string) {
  await run(BACK, 'write', async ({ db, session }) => {
    const id = text(form, 'id')
    const rows = await must<{ id: string; client_id: string | null }[] | null>(
      db.from('mkt_opportunities').update({ status, decided_by: session.id, updated_at: new Date().toISOString(), ...extra }).eq('id', id).in('status', ['open', 'approved', 'deferred']).select('id, client_id'),
      'opportunity',
    )
    if (!rows?.length) throw new MarketingError('That opportunity has already been decided.')
    await log(db, action, { type: 'opportunity', id, clientId: rows[0].client_id }, extra)
    return { ok }
  })
}

export async function deferOpportunity(form: FormData) {
  const until = (() => {
    try {
      return date(form, 'until')
    } catch {
      return null
    }
  })()
  if (!until || until <= sofiaToday()) {
    await run(BACK, 'write', async () => {
      throw new MarketingError('Choose a future date to defer to.')
    })
  }
  await decide(form, 'deferred', { defer_until: until }, 'opportunity.deferred', 'Deferred. It returns to the list after that date if it still applies.')
}

export async function dismissOpportunity(form: FormData) {
  await decide(form, 'dismissed', {}, 'opportunity.dismissed', 'Dismissed. It will not be raised again.')
}

export async function approveOpportunity(form: FormData) {
  await decide(form, 'approved', {}, 'opportunity.approved', 'Approved. Convert it to a task when someone should act on it.')
}

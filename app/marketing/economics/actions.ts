'use server'

import { run, safeBack, text } from '@/lib/marketing/actions'
import { DEFAULT_INPUTS, type EconomicsInputs } from '@/lib/marketing/economics'
import { MarketingError, log, must } from '@/lib/marketing/service'
import { uuidOrNull } from '../campaigns/plan'

/**
 * Saved sets of assumptions for the economics calculator. A model is inputs
 * only: the forecast is recomputed from them every time it is opened, so a
 * saved model can never show an output the current arithmetic would not.
 */

const BASE = '/marketing/economics'
const SCENARIOS = ['conservative', 'expected', 'optimistic', 'custom']
const RATES = ['contactRate', 'qualificationRate', 'bookingRate', 'attendanceRate', 'acceptanceRate', 'contributionMargin', 'collectionRate']

export async function saveModel(form: FormData) {
  await run(BASE, 'write', async ({ db }) => {
    const name = text(form, 'name').slice(0, 80)
    if (!name) throw new MarketingError('Give the model a name.')
    const scenario = text(form, 'scenario')
    if (!SCENARIOS.includes(scenario)) throw new MarketingError('Choose which case these inputs are.')
    let parsed: Record<string, unknown>
    try { parsed = JSON.parse(text(form, 'inputs')) as Record<string, unknown> } catch { throw new MarketingError('The assumptions could not be read. Reload the page and try again.') }
    // Only the keys the calculator knows, each a sane number: what is stored is read back into arithmetic.
    const inputs = Object.fromEntries(Object.keys(DEFAULT_INPUTS).map((key) => {
      const n = Number(parsed?.[key])
      if (!Number.isFinite(n) || n < 0 || n > 1e9 || (RATES.includes(key) && n > 1)) throw new MarketingError(`"${key}" is not a usable number.`)
      return [key, n]
    })) as unknown as EconomicsInputs
    const clientId = uuidOrNull(text(form, 'client_id'))
    const client = clientId ? ((await must(db.from('mkt_clients').select('id, code').eq('id', clientId).maybeSingle(), 'client')) as { id: string; code: string } | null) : null
    if (clientId && !client) throw new MarketingError('That client does not exist.')
    const row = (await must(db.from('mkt_commercial_models').insert({ client_id: client?.id ?? null, name, scenario, inputs }).select('id').single(), 'model')) as { id: string }
    await log(db, 'economics.model_saved', { type: 'commercial_model', id: row.id, clientId: client?.id ?? null }, { scenario })
    return { to: `${BASE}?${client ? `client=${client.code}&` : ''}model=${row.id}`, ok: `Saved as "${name}".` }
  })
}

export async function deleteModel(form: FormData) {
  await run(safeBack(text(form, 'back'), BASE), 'write', async ({ db }) => {
    const id = text(form, 'id')
    const row = (await must(db.from('mkt_commercial_models').select('id, client_id').eq('id', id).maybeSingle(), 'model')) as { id: string; client_id: string | null } | null
    if (!row) throw new MarketingError('That model does not exist.')
    await must(db.from('mkt_commercial_models').delete().eq('id', id), 'model')
    await log(db, 'economics.model_deleted', { type: 'commercial_model', id, clientId: row.client_id })
    return { ok: 'Model deleted.' }
  })
}

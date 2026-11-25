'use server'

import { flag, run, text } from '@/lib/marketing/actions'
import { adLibraryFromEnv, importAdLibrary } from '@/lib/marketing/integrations/adlibrary'
import { metaFromEnv } from '@/lib/marketing/integrations/meta'
import { syncMeta } from '@/lib/marketing/integrations/meta-sync'
import { addDays, normaliseError } from '@/lib/marketing/integrations/types'
import { MarketingError, log, must, type Db } from '@/lib/marketing/service'
import type { Client } from '@/lib/marketing/types'

/**
 * What an administrator can do from the Integration Centre. Every action runs
 * as the signed-in member of staff under row level security, and every call to
 * an outside service is written to mkt_sync_runs whether it worked or not, so
 * "connected" on the page is always the record of a call that was made.
 *
 * Credentials are read from the environment inside the adapters. No action
 * here accepts, stores or returns one. There is no "connect" form because
 * there is nothing to type a secret into.
 */

const BACK = '/marketing/integrations'

async function clientById(db: Db, id: string): Promise<Client> {
  const client = (await must(db.from('mkt_clients').select('*').eq('id', id).maybeSingle(), 'client')) as unknown as Client | null
  if (!client) throw new MarketingError('Choose a client.')
  return client
}

async function finish(db: Db, runId: string, patch: Record<string, unknown>): Promise<void> {
  await must(db.from('mkt_sync_runs').update({ ...patch, finished_at: new Date().toISOString() }).eq('id', runId).select(), 'sync run')
}

/** Verify the Meta token, its permissions and, when a client is chosen, that client's ad account. A live call, recorded. */
export async function testMetaConnection(form: FormData) {
  await run(`${BACK}#meta`, 'admin', async ({ db, session }) => {
    const meta = metaFromEnv()
    if (!meta.provider) throw new MarketingError(meta.reason)
    const clientId = text(form, 'client_id')
    const client = clientId ? await clientById(db, clientId) : null
    if (client && !client.meta_ad_account) throw new MarketingError('That client has no Meta ad account id on its profile.')
    const row = (await must(db.from('mkt_sync_runs').insert({ provider: 'meta', client_id: client?.id ?? null, kind: 'verify', mode: 'live', status: 'running', started_by: session.id }).select().single(), 'sync run')) as { id: string }
    try {
      const result = await meta.provider.verify(client?.meta_ad_account ?? null)
      const missing = result.permissions.missing
      // A token that answers but cannot read ads is not a working connection.
      const stats = { token_user: result.user.name, permissions_granted: result.permissions.granted, permissions_missing: missing, account_checked: Boolean(result.account), account_status: result.account?.accountStatus ?? null, account_currency: result.account?.currency ?? null, usage_pct: meta.provider.usagePct() }
      if (missing.length) {
        await finish(db, row.id, { status: 'failed', stats: { ...stats, error_kind: 'permission' }, error: `The token is valid but lacks: ${missing.join(', ')}.` })
        throw new MarketingError(`The token works but is missing the permission ${missing.join(', ')}. Nothing can be synced until it is granted.`)
      }
      await finish(db, row.id, { status: 'ok', stats })
      await log(db, 'integration.verified', { type: 'sync_run', id: row.id, clientId: client?.id ?? null }, { provider: 'meta', account_checked: Boolean(result.account) })
      return { ok: client ? `Meta answered. The token can read ${client.name}'s ad account.` : 'Meta answered and the token has ads_read. Test again with a client to check its ad account.' }
    } catch (err) {
      if (err instanceof MarketingError) throw err
      const normal = normaliseError(err, [meta.token])
      await finish(db, row.id, { status: 'failed', error: normal.message, stats: { error_kind: normal.kind, usage_pct: meta.provider.usagePct() } })
      throw new MarketingError(`Meta did not accept the test: ${normal.message}`)
    }
  })
}

/** Sync one client's campaigns, ads and daily figures now. 7 days is the incremental window; 30 and 90 are history imports. */
export async function syncNow(form: FormData) {
  await run(`${BACK}#meta`, 'admin', async ({ db, session }) => {
    const meta = metaFromEnv()
    if (!meta.provider) throw new MarketingError(meta.reason)
    const client = await clientById(db, text(form, 'client_id'))
    if (!client.meta_ad_account) throw new MarketingError('That client has no Meta ad account id on its profile.')
    const days = [7, 30, 90].includes(Number(text(form, 'days'))) ? Number(text(form, 'days')) : 7
    const today = new Date().toISOString().slice(0, 10)
    const result = await syncMeta(db, meta.provider, client, { since: addDays(today, -(days - 1)), until: today, mode: 'live', startedBy: session.id, today, secrets: [meta.token] })
    if (result.status === 'failed' || !result.stats) throw new MarketingError(`The sync failed: ${result.error ?? 'unknown error'}`)
    const s = result.stats
    return { ok: `Synced ${client.name}, last ${days} days: ${s.campaigns_seen} campaigns, ${s.ads_seen} ads (${s.ads_unclassified} not matched to a concept), ${s.figures_written} daily figures, ${s.no_delivery} switched on with no delivery.` }
  })
}

/** Stop syncing a client. The credential is not touched: it lives in the deployment environment, not here. */
export async function stopSyncing(form: FormData) {
  await run(`${BACK}#meta`, 'admin', async ({ db }) => {
    if (!flag(form, 'confirm')) throw new MarketingError('Tick the box to confirm.')
    const client = await clientById(db, text(form, 'client_id'))
    await must(db.from('mkt_clients').update({ meta_ad_account: null, updated_at: new Date().toISOString() }).eq('id', client.id).select(), 'client')
    await log(db, 'integration.sync_stopped', { type: 'client', id: client.id, clientId: client.id }, { provider: 'meta' })
    return { ok: `${client.name} will no longer be synced. Campaigns, ads and figures already on file are kept.` }
  })
}

/** One small live search, to find out whether the Ad Library answers for a country. Recorded as a verify run. */
export async function testAdLibrary(form: FormData) {
  await run(`${BACK}#meta_ad_library`, 'admin', async ({ db, session }) => {
    const library = adLibraryFromEnv()
    if (!library.provider) throw new MarketingError(library.reason)
    const country = text(form, 'country').toUpperCase()
    if (!/^[A-Z]{2}$/.test(country)) throw new MarketingError('Give the country as a two-letter code, for example BG.')
    const row = (await must(db.from('mkt_sync_runs').insert({ provider: 'meta_ad_library', kind: 'verify', mode: 'live', status: 'running', started_by: session.id, stats: { country } }).select().single(), 'sync run')) as { id: string }
    try {
      const ads = await library.provider.search({ terms: text(form, 'terms') || 'dental', country, limit: 5 })
      await finish(db, row.id, { status: 'ok', stats: { country, returned: ads.length } })
      return { ok: ads.length ? `The Ad Library answered with ${ads.length} advertisement${ads.length === 1 ? '' : 's'} for ${country}.` : `The Ad Library answered, with no advertisements for ${country}. Meta may not cover commercial advertisements there.` }
    } catch (err) {
      const normal = normaliseError(err, [library.token])
      await finish(db, row.id, { status: 'failed', error: normal.message, stats: { country, error_kind: normal.kind } })
      throw new MarketingError(`The Ad Library did not accept the test: ${normal.message}`)
    }
  })
}

export async function importFromAdLibrary(form: FormData) {
  await run(`${BACK}#meta_ad_library`, 'admin', async ({ db, session }) => {
    const library = adLibraryFromEnv()
    if (!library.provider) throw new MarketingError(library.reason)
    const terms = text(form, 'terms')
    const country = text(form, 'country').toUpperCase()
    if (terms.length < 2) throw new MarketingError('Give the words to search for.')
    if (!/^[A-Z]{2}$/.test(country)) throw new MarketingError('Give the country as a two-letter code, for example BG.')
    const result = await importAdLibrary(db, library.provider, { terms, country, treatmentId: text(form, 'treatment_id') || null, startedBy: session.id, secrets: [library.token] })
    if (result.status === 'failed') throw new MarketingError(`The import failed: ${result.error ?? 'unknown error'}`)
    return { to: '/marketing/research?status=unreviewed', ok: `${result.added} advertisement${result.added === 1 ? '' : 's'} saved as unreviewed research; ${result.duplicates} already on file.` }
  })
}

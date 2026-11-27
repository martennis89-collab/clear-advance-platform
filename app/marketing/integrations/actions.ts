'use server'

import { flag, nullable, run, text } from '@/lib/marketing/actions'
import { adLibraryFromEnv, importAdLibrary } from '@/lib/marketing/integrations/adlibrary'
import { FixtureAdsProvider } from '@/lib/marketing/integrations/fixtures'
import { lookbackDays, metaFromEnv, validAccountId, type AdsProvider } from '@/lib/marketing/integrations/meta'
import { syncMeta } from '@/lib/marketing/integrations/meta-sync'
import { FIXTURE_SCENARIOS, addDays, explainError, fixtureMode, normaliseError, type FixtureScenario } from '@/lib/marketing/integrations/types'
import { MarketingError, log, must, type Db } from '@/lib/marketing/service'
import type { Client } from '@/lib/marketing/types'

/**
 * What an administrator can do from the Integration Centre. Every action runs
 * as the signed-in member of staff under row level security, and every call to
 * an outside service is written to mkt_sync_runs whether it worked or not, so
 * "connected" on the page is always the record of a call that was made.
 *
 * Credentials are read from the environment inside the adapters. No action
 * here accepts, stores or returns one. What can be typed in is per-client,
 * non-secret configuration: an ad account id, a page id, a project link and
 * the sync switch.
 *
 * Fixture runs exist for browser QA without credentials. They need fixture
 * mode (lib/marketing/integrations/types.ts fixtureMode), are recorded with
 * mode 'fixture', and never count as a connection.
 */

const BACK = '/marketing/integrations'

async function clientById(db: Db, id: string): Promise<Client & { meta_sync_enabled?: boolean }> {
  const client = (await must(db.from('mkt_clients').select('*').eq('id', id).maybeSingle(), 'client')) as unknown as (Client & { meta_sync_enabled?: boolean }) | null
  if (!client) throw new MarketingError('Choose a client.')
  return client
}

async function finish(db: Db, runId: string, patch: Record<string, unknown>): Promise<void> {
  await must(db.from('mkt_sync_runs').update({ ...patch, finished_at: new Date().toISOString() }).eq('id', runId).select(), 'sync run')
}

/**
 * The provider for this request: the fixture when the form asks for it AND
 * fixture mode is on, otherwise the live adapter. A fixture asked for with
 * fixture mode off is refused rather than quietly run live.
 */
function adsProviderFor(form: FormData): { provider: AdsProvider; secrets: string[]; fixture: boolean } {
  if (flag(form, 'fixture')) {
    const mode = fixtureMode(process.env)
    if (!mode.on) throw new MarketingError(mode.reason)
    const raw = text(form, 'scenario')
    const scenario: FixtureScenario = (FIXTURE_SCENARIOS as readonly string[]).includes(raw) ? (raw as FixtureScenario) : 'ok'
    return { provider: new FixtureAdsProvider({ scenario }), secrets: [], fixture: true }
  }
  const meta = metaFromEnv()
  if (!meta.provider) throw new MarketingError(meta.reason)
  return { provider: meta.provider, secrets: [meta.token], fixture: false }
}

/** Verify the Meta token, its permissions and, when a client is chosen, that client's ad account. Recorded as a run. */
export async function testMetaConnection(form: FormData) {
  await run(`${BACK}#meta`, 'admin', async ({ db, session }) => {
    const { provider, secrets, fixture } = adsProviderFor(form)
    const clientId = text(form, 'client_id')
    const client = clientId ? await clientById(db, clientId) : null
    if (client && !client.meta_ad_account) throw new MarketingError('That client has no Meta ad account id. Enter it under "Client configuration".')
    const tag = fixture ? 'FIXTURE - not live. ' : ''
    const row = (await must(db.from('mkt_sync_runs').insert({ provider: 'meta', client_id: client?.id ?? null, kind: 'verify', mode: provider.mode, status: 'running', started_by: session.id }).select().single(), 'sync run')) as { id: string }
    try {
      const result = await provider.verify(client?.meta_ad_account ?? null)
      const missing = result.permissions.missing
      // Names of permissions and the account's own status and currency: nothing about a person.
      const stats = { permissions_granted: result.permissions.granted, permissions_missing: missing, account_checked: Boolean(result.account), account_status: result.account?.accountStatus ?? null, account_currency: result.account?.currency ?? null, usage_pct: provider.usagePct() }
      if (missing.length) {
        const message = `Permission denied: the token works but lacks ${missing.join(', ')}. Grant it to the system user's token; nothing can be synced until then.`
        // A token that answers but cannot read ads is not a working connection.
        await finish(db, row.id, { status: 'failed', stats: { ...stats, error_kind: 'permission' }, error: message })
        throw new MarketingError(`${tag}${message}`)
      }
      await finish(db, row.id, { status: 'ok', stats })
      await log(db, 'integration.verified', { type: 'sync_run', id: row.id, clientId: client?.id ?? null }, { provider: 'meta', mode: provider.mode, account_checked: Boolean(result.account) })
      return { ok: `${tag}${client ? `Meta answered. The token can read ${client.name}'s ad account.` : 'Meta answered and the token has ads_read. Test again with a client to check its ad account.'}` }
    } catch (err) {
      if (err instanceof MarketingError) throw err
      const normal = normaliseError(err, secrets)
      await finish(db, row.id, { status: 'failed', error: explainError(normal), stats: { error_kind: normal.kind, usage_pct: provider.usagePct() } })
      throw new MarketingError(`${tag}The test failed. ${explainError(normal)}`)
    }
  })
}

/**
 * Sync one client now. "recent" is the incremental window (the look-back,
 * 7 days unless MARKETING_META_LOOKBACK_DAYS says otherwise); 30 and 90 are
 * history imports, fetched 30 days at a time. All of them are idempotent: a
 * day already on file is replaced, never added to.
 */
export async function syncNow(form: FormData) {
  await run(`${BACK}#meta`, 'admin', async ({ db, session }) => {
    const { provider, secrets, fixture } = adsProviderFor(form)
    const client = await clientById(db, text(form, 'client_id'))
    if (!client.meta_ad_account) throw new MarketingError('That client has no Meta ad account id. Enter it under "Client configuration".')
    if (client.meta_sync_enabled === false) throw new MarketingError(`Sync is switched off for ${client.name}. Switch it on under "Client configuration" first.`)
    const window = text(form, 'days')
    const recent = lookbackDays(process.env)
    const days = window === '30' ? 30 : window === '90' ? 90 : recent
    const today = new Date().toISOString().slice(0, 10)
    const result = await syncMeta(db, provider, client, {
      since: addDays(today, -(days - 1)), until: today, mode: provider.mode, kind: days > recent ? 'history' : 'sync', startedBy: session.id, today, secrets,
    })
    const tag = fixture ? 'FIXTURE - not live. ' : ''
    if (result.status === 'failed' || !result.stats) throw new MarketingError(`${tag}The sync failed. ${result.error ?? ''}`.trim())
    const s = result.stats
    return { ok: `${tag}Synced ${client.name}, last ${days} days: ${s.campaigns_seen} campaigns, ${s.adsets_seen} ad sets, ${s.ads_seen} ads (${s.ads_unclassified} not matched to a concept), ${s.figures_written} daily figures; ${s.delivering} delivering, ${s.no_delivery} with no delivery.` }
  })
}

const PAGE_ID = /^\d{5,25}$/

/**
 * Per-client, non-secret configuration: the ad account and page Meta knows
 * the client by, the Higgsfield project link, and whether the sync runs for
 * it. Admin only, validated, and audit-logged with what changed (field names,
 * not values beyond the switch).
 */
export async function saveClientIntegration(form: FormData) {
  await run(`${BACK}#clients`, 'admin', async ({ db }) => {
    const client = await clientById(db, text(form, 'client_id'))
    const rawAccount = text(form, 'meta_ad_account')
    const account = rawAccount ? validAccountId(rawAccount) : null
    if (rawAccount && !account) throw new MarketingError('The Meta ad account id must be "act_" followed by digits (for example act_1234567890), or digits alone.')
    const page = nullable(form, 'meta_page_id')
    if (page && !PAGE_ID.test(page)) throw new MarketingError('The Meta page id is digits only.')
    const project = nullable(form, 'higgsfield_project_url')
    if (project) {
      let url: URL | null = null
      try {
        url = new URL(project)
      } catch {
        url = null
      }
      if (!url || url.protocol !== 'https:') throw new MarketingError('The Higgsfield project link must be a full https:// address.')
    }
    const enabled = flag(form, 'meta_sync_enabled')
    const patch = { meta_ad_account: account, meta_page_id: page, higgsfield_project_url: project, meta_sync_enabled: enabled }
    const before = { meta_ad_account: client.meta_ad_account, meta_page_id: client.meta_page_id, higgsfield_project_url: client.higgsfield_project_url, meta_sync_enabled: client.meta_sync_enabled ?? true }
    const changed = (Object.keys(patch) as (keyof typeof patch)[]).filter((k) => patch[k] !== before[k])
    if (!changed.length) return { ok: `Nothing changed for ${client.name}.` }
    await must(db.from('mkt_clients').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', client.id).select(), 'client')
    await log(db, 'integration.client_configured', { type: 'client', id: client.id, clientId: client.id }, { changed: changed.join(','), meta_sync_enabled: enabled })
    return { ok: `Saved ${client.name}: ${changed.map((k) => k.replace(/_/g, ' ')).join(', ')}.` }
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
      return { ok: ads.length ? `The Ad Library answered with ${ads.length} advertisement${ads.length === 1 ? '' : 's'} for ${country}.` : `The Ad Library answered, with no advertisements for ${country}. Meta may not return commercial advertisements for that country.` }
    } catch (err) {
      const normal = normaliseError(err, [library.token])
      await finish(db, row.id, { status: 'failed', error: explainError(normal), stats: { country, error_kind: normal.kind } })
      throw new MarketingError(`The Ad Library test failed. ${explainError(normal)}`)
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
    if (result.status === 'failed') throw new MarketingError(`The import failed. ${result.error ?? ''}`.trim())
    return { to: '/marketing/research?status=unreviewed', ok: `${result.added} advertisement${result.added === 1 ? '' : 's'} saved as unreviewed research; ${result.duplicates} already on file.` }
  })
}

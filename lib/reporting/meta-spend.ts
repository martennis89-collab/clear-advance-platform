import type { SupabaseClient } from '@supabase/supabase-js'
import { graphBase, META_API_VERSION } from '@/lib/delivery/meta'

/**
 * Campaign spend from Meta, by day, for the monthly outcome report.
 *
 * Read-only by construction: one agency system-user token with `ads_read` and
 * nothing else, held in the environment rather than this database, the same way
 * Google refresh tokens are kept out of it. The per-client Conversions API
 * tokens are not reused - they are dataset tokens and stay single-purpose.
 *
 * Every run re-reads the trailing week and overwrites it, because Meta restates
 * recent days. A day synced once and never again would quietly disagree with
 * Ads Manager, and the first time a clinic checks the report against it is the
 * last time they trust it.
 */

export interface SpendRow {
  spend_date: string
  campaign_id: string
  campaign_name: string
  spend_minor: number
  currency: string
  impressions: number | null
  clicks: number | null
}

export type SpendFetch =
  | { ok: true; rows: SpendRow[]; currency: string; timezone: string | null }
  | { ok: false; errorCode: string }

type Fetch = typeof fetch

// Comfortably more than any client's campaigns x days in a sync window. A page
// count this high means something is looping, not that an account is that big.
const MAX_PAGES = 40

/**
 * Meta reports spend as a decimal string in the account currency ("1234.5").
 * Parsed as text, never through a float: this number is what a clinic is told it
 * spent, and it has to match Ads Manager to the cent.
 */
export function spendToMinor(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const text = String(value).trim()
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text)
  if (!match) return null
  const [, whole, fraction = ''] = match
  const cents = Number(whole) * 100 + Number((fraction + '00').slice(0, 2))
  // Half up on the third decimal, which Meta occasionally sends.
  const rounded = cents + (Number(fraction[2] ?? '0') >= 5 ? 1 : 0)
  return Number.isSafeInteger(rounded) ? rounded : null
}

/** Minor units here mean hundredths, as everywhere else on the platform. */
function hasTwoDecimals(currency: string): boolean {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits === 2
  } catch {
    return false
  }
}

const count = (value: unknown): number | null => {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null
}

async function metaGet(url: string, token: string, fetchImpl: Fetch): Promise<{ ok: true; body: any } | { ok: false; errorCode: string }> {
  try {
    const res = await fetchImpl(url, {
      // In a header, not the query string, so the token never sits in a URL
      // that a proxy, a log line or Meta's own `paging.next` could repeat.
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15000),
    })
    const body = await res.json().catch(() => null)
    if (!res.ok) {
      // Meta's numeric code only ("190" is an expired token, "200" missing
      // permission). The message text is not kept: the client can read this.
      const code = body?.error?.code
      return { ok: false, errorCode: code !== undefined ? String(code) : `http_${res.status}` }
    }
    return { ok: true, body }
  } catch {
    return { ok: false, errorCode: 'network' }
  }
}

export async function fetchCampaignSpend(args: {
  accountId: string
  since: string
  until: string
  token: string | undefined
  fetchImpl?: Fetch
}): Promise<SpendFetch> {
  const { accountId, since, until, token, fetchImpl = fetch } = args
  if (!token) return { ok: false, errorCode: 'no_token' }

  const base = `${graphBase()}/${META_API_VERSION}`
  const account = await metaGet(`${base}/${accountId}?fields=currency,timezone_name`, token, fetchImpl)
  if (!account.ok) return account
  const currency = String(account.body?.currency ?? '').toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency) || !hasTwoDecimals(currency)) return { ok: false, errorCode: 'unsupported_currency' }
  const timezone = typeof account.body?.timezone_name === 'string' ? account.body.timezone_name : null

  const params = new URLSearchParams({
    level: 'campaign',
    time_increment: '1',
    time_range: JSON.stringify({ since, until }),
    fields: 'campaign_id,campaign_name,spend,impressions,inline_link_clicks,date_start',
    limit: '500',
  })
  let next: string | null = `${base}/${accountId}/insights?${params}`
  const rows: SpendRow[] = []
  const origin = new URL(base).origin

  for (let page = 0; next; page += 1) {
    if (page >= MAX_PAGES) return { ok: false, errorCode: 'too_many_pages' }
    const result = await metaGet(next, token, fetchImpl)
    if (!result.ok) return result
    for (const item of (result.body?.data ?? []) as Record<string, unknown>[]) {
      const spend_minor = spendToMinor(item.spend)
      const campaign_id = typeof item.campaign_id === 'string' ? item.campaign_id : null
      const spend_date = typeof item.date_start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date_start) ? item.date_start : null
      // A row we cannot read exactly is a row we must not report. Failing the
      // whole sync keeps yesterday's good figures instead of storing a wrong one.
      if (spend_minor === null || !campaign_id || !spend_date) return { ok: false, errorCode: 'unreadable_row' }
      rows.push({
        spend_date,
        campaign_id,
        campaign_name: typeof item.campaign_name === 'string' && item.campaign_name ? item.campaign_name : campaign_id,
        spend_minor,
        currency,
        impressions: count(item.impressions),
        clicks: count(item.inline_link_clicks),
      })
    }
    const candidate = result.body?.paging?.next
    // Only ever follow Meta back to Meta: the bearer token goes with the request.
    next = typeof candidate === 'string' && new URL(candidate).origin === origin ? candidate : null
  }

  return { ok: true, rows, currency, timezone }
}

/** The storage a sync needs, narrowed so the decision logic is testable without a database. */
export interface SpendStore {
  upsert(organizationId: string, accountId: string, rows: SpendRow[]): Promise<void>
  recordSync(entry: {
    organization_id: string
    ad_account_id: string
    started_at: string
    status: 'ok' | 'failed'
    rows_upserted: number
    error_code: string | null
    account_currency: string | null
    account_timezone: string | null
  }): Promise<void>
}

export type SyncOutcome = { status: 'ok'; rows: number } | { status: 'failed'; errorCode: string }

export async function syncOrganizationSpend(args: {
  store: SpendStore
  organization: { id: string; slug: string; meta_ad_account_id: string | null }
  since: string
  until: string
  token: string | undefined
  fetchImpl?: Fetch
}): Promise<SyncOutcome> {
  const { store, organization, since, until, token, fetchImpl } = args
  const accountId = organization.meta_ad_account_id
  if (!accountId) return { status: 'failed', errorCode: 'no_ad_account' }

  const startedAt = new Date().toISOString()
  const fetched = await fetchCampaignSpend({ accountId, since, until, token, fetchImpl })
  let outcome: SyncOutcome
  if (!fetched.ok) {
    outcome = { status: 'failed', errorCode: fetched.errorCode }
  } else {
    try {
      await store.upsert(organization.id, accountId, fetched.rows)
      outcome = { status: 'ok', rows: fetched.rows.length }
    } catch {
      outcome = { status: 'failed', errorCode: 'store' }
    }
  }

  // Log the slug and the account, never anything else (CLAUDE.md #6).
  if (outcome.status === 'failed') {
    console.error('[spend-sync] failed', { organization: organization.slug, account: accountId, code: outcome.errorCode })
  }

  try {
    await store.recordSync({
      organization_id: organization.id,
      ad_account_id: accountId,
      started_at: startedAt,
      status: outcome.status,
      rows_upserted: outcome.status === 'ok' ? outcome.rows : 0,
      error_code: outcome.status === 'failed' ? outcome.errorCode : null,
      account_currency: fetched.ok ? fetched.currency : null,
      account_timezone: fetched.ok ? fetched.timezone : null,
    })
  } catch {
    console.error('[spend-sync] could not record the sync', { organization: organization.slug })
  }
  return outcome
}

const UPSERT_CHUNK = 500

/** Service-role store. Spend has no write policy, so nothing else could write it. */
export function supabaseSpendStore(db: SupabaseClient): SpendStore {
  return {
    async upsert(organizationId, accountId, rows) {
      const fetchedAt = new Date().toISOString()
      for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
        const { error } = await db.from('ad_spend_daily').upsert(
          rows.slice(i, i + UPSERT_CHUNK).map((row) => ({
            organization_id: organizationId,
            provider: 'meta',
            ad_account_id: accountId,
            fetched_at: fetchedAt,
            ...row,
          })),
          { onConflict: 'organization_id,provider,ad_account_id,spend_date,campaign_id' },
        )
        if (error) throw error
      }
    },
    async recordSync(entry) {
      const { error } = await db.from('ad_spend_syncs').insert({ ...entry, finished_at: new Date().toISOString() })
      if (error) throw error
    },
  }
}

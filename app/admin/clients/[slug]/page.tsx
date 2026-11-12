import { randomUUID } from 'node:crypto'
import { CommerceOrders } from '@/components/CommerceOrders'
import { ClientSettingsForm, CommerceConnectionForm, type CommerceConnectionView } from '@/components/CommerceForms'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { LeadsTable } from '@/components/LeadsTable'
import { summariseDeliveries } from '@/lib/delivery/health'
import { EVENT_LABEL_EN, EVENT_SEQUENCE } from '@/lib/events'
import { formatMoney } from '@/lib/money'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Lead, Organization, TrackingEvent } from '@/lib/types'
import { DestinationForm } from '@/components/DestinationForm'
import { ApiKeyMinter } from '@/components/ApiKeyMinter'
import { ClientLoginCreator } from '@/components/ClientLoginCreator'
import { DeleteClientPanel } from '@/components/DeleteClientPanel'
import { TestDataPanel } from '@/components/TestDataPanel'
import {
  dispatchPendingDeliveries,
  retryFailedDeliveries,
  syncSpendNow,
} from '@/app/admin/clients/actions'

// What an operator should do about a failed spend sync. Meta's own codes where
// they are unambiguous; ours for the failures that happen before Meta answers.
const SPEND_SYNC_HELP: Record<string, string> = {
  no_token: 'META_ADS_READ_TOKEN is not set in this environment.',
  no_ad_account: 'No Meta ad account is set for this client.',
  '190': 'The agency token is invalid or expired. Generate a new system-user token.',
  '200': 'The system user is not assigned to this ad account. Add it with "View performance".',
  '10': 'The system user is not assigned to this ad account. Add it with "View performance".',
  '100': 'Meta does not recognise this ad account id, or the token cannot see it.',
  '17': 'Meta rate limit. The next nightly run will retry.',
  '4': 'Meta rate limit. The next nightly run will retry.',
  network: 'Meta could not be reached. The next nightly run will retry.',
  unsupported_currency: 'The ad account bills in a currency without two decimals; the report cannot store it exactly.',
  unreadable_row: 'Meta returned a row that could not be read exactly. Nothing was overwritten.',
  store: 'The spend could not be saved. Check the database migration 0032 is applied.',
}

export const dynamic = 'force-dynamic'

/** One client, seen from the Clear Advance side. Same data, our chrome. */
export default async function AdminClientPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const supabase = await createSupabaseServerClient()

  const { data: organization } = await supabase
    .from('organizations')
    .select('*')
    .eq('slug', slug)
    .maybeSingle()
  if (!organization) notFound()

  const org = organization as Organization

  const { data: memberships } = await supabase
    .from('organization_members')
    .select('user_id, role')
    .eq('organization_id', org.id)
  const memberIds = (memberships ?? []).map((membership) => membership.user_id)
  const { data: memberProfiles } = memberIds.length
    ? await supabase.from('profiles').select('id, email, full_name').in('id', memberIds)
    : { data: [] }
  const profilesById = new Map((memberProfiles ?? []).map((profile) => [profile.id, profile]))

  const [
    { data: leads },
    { data: eventRows },
    { data: deliveryRows },
    { count: testLeadCount },
    { count: testOrderCount },
    { data: integration },
    { count: leadCount },
    { count: orderCount },
    { data: lastSpendSync },
  ] = await Promise.all([
    supabase
      .from('leads')
      .select('*')
      .eq('organization_id', org.id)
      .order('created_at', { ascending: false })
      .limit(200),
    supabase
      .from('tracking_events')
      .select('event_name, value_minor')
      .eq('organization_id', org.id),
    supabase
      .from('event_deliveries')
      .select('status, delivered_at, last_error, permanent_failure')
      .eq('organization_id', org.id),
    supabase
      .from('leads')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', org.id)
      .eq('is_test', true),
    supabase
      .from('commerce_orders')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', org.id)
      .eq('livemode', false),
    supabase
      .from('integrations')
      .select(
        'provider, endpoint_url, secret_hint, enabled, test_mode, meta_pixel_id, meta_capi_token_hint, meta_test_event_code',
      )
      .eq('organization_id', org.id)
      .maybeSingle(),
    // Whole-client totals for the delete panel. `leads` above is capped at 200
    // for the table; a number that said "200 leads" for a client with 900 would
    // understate exactly the thing someone is about to destroy.
    supabase
      .from('leads')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', org.id),
    supabase
      .from('commerce_orders')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', org.id),
    supabase
      .from('ad_spend_syncs')
      .select('started_at, status, rows_upserted, error_code, account_currency, account_timezone')
      .eq('organization_id', org.id)
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ])

  // What we will be able to send to Meta and Google once V0.6 exists. Counts,
  // not charts - this is a readiness check, not reporting.
  // Tracking health, from our own delivery record rather than a vendor's status
  // page: how much of what we recorded actually reached the client's container.
  const delivery = summariseDeliveries(deliveryRows ?? [])
  const { lastDeliveredAt, lastError, lastUnsendableError } = delivery

  const signal = new Map<string, { count: number; valueMinor: number }>()
  for (const event of (eventRows ?? []) as Pick<
    TrackingEvent,
    'event_name' | 'value_minor'
  >[]) {
    const tally = signal.get(event.event_name) ?? { count: 0, valueMinor: 0 }
    tally.count += 1
    tally.valueMinor += event.value_minor ?? 0
    signal.set(event.event_name, tally)
  }

  const { data: connections } = org.client_type === 'ecommerce' ? await supabase.from('commerce_connections').select('id, provider, name, source_url, enabled, livemode, consent_notice_verified').eq('organization_id', org.id).order('created_at') : { data: [] }
  const baseUrl = process.env.APP_BASE_URL?.replace(/\/$/, '') ?? ''

  return (
    <section className="flex flex-col gap-6">
      <div>
        <Link href="/admin" className="text-xs text-[var(--color-muted)] underline underline-offset-4">
          All clients
        </Link>
        <h1 className="mt-2 text-lg font-medium tracking-tight">{org.name}</h1>
        <p className="text-sm text-[var(--color-muted)]">
          {org.domain ?? 'no domain set'} · {org.currency} · {org.timezone}
        </p>
        {/*
          The console configures a client; its leads live in the client's own
          dashboard. Without this link the only way there is typing the address,
          which left stages, call notes and appointments invisible from here.
        */}
        <div className="mt-3 flex flex-wrap gap-2 text-sm">
          <Link
            href={`/o/${org.slug}/leads`}
            className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-1.5"
          >
            Leads: stage, call notes, appointments →
          </Link>
          <Link
            href={`/o/${org.slug}`}
            className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-1.5"
          >
            Client dashboard →
          </Link>
        </div>
      </div>

      <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5"><ClientSettingsForm org={org}/></div>

      <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
        <h2 className="text-sm font-medium">Destination</h2>
        <DestinationForm orgSlug={org.slug} destination={integration ?? null} />
      </div>

      {org.client_type === 'ecommerce' ? <section className="space-y-5 rounded border border-[var(--color-line)] bg-white p-5">
        <h2 className="font-medium">Order source connections</h2>
        <p className="text-sm text-[var(--color-muted)]">Where this shop’s paid orders come from. One source is enough for most shops; the form asks how the shop takes payments and sets the rest up from that.</p>
        {(connections ?? []).map(connection => <div key={connection.id} className="space-y-3 border-t border-[var(--color-line)] pt-4">
          <p className="break-all text-sm"><strong>Webhook URL:</strong> {baseUrl}/api/v1/commerce/{connection.id}</p>
          <CommerceConnectionForm slug={org.slug} connection={connection as CommerceConnectionView}/>
        </div>)}
        {(connections ?? []).length < 2 ? <CommerceConnectionForm slug={org.slug} newConnectionId={randomUUID()} webhookBase={baseUrl}/> : null}
      </section> : (
      <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
        <h2 className="text-sm font-medium">Landing page key</h2>
        <p className="mt-1 text-sm text-[var(--color-muted)]">
          Identifies this client when the landing page posts a lead. The platform resolves
          the organisation from the key, so the page never sends an id it could get wrong.
        </p>
        <ApiKeyMinter orgSlug={org.slug} />
      </div>
      )}

      <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
        <h2 className="text-sm font-medium">Client access</h2>
        <p className="mt-1 text-sm text-[var(--color-muted)]">
          Creates an account that can access only this client workspace. Existing accounts
          are never silently attached to another client.
        </p>
        {(memberships ?? []).length > 0 ? (
          <ul className="mt-3 divide-y divide-[var(--color-line)] rounded border border-[var(--color-line)] text-sm">
            {(memberships ?? []).map((membership) => {
              const profile = profilesById.get(membership.user_id)
              return (
                <li key={membership.user_id} className="flex items-center justify-between gap-4 px-3 py-2">
                  <span className="min-w-0">
                    <span className="block truncate">{profile?.full_name || profile?.email || 'Client user'}</span>
                    {profile?.full_name && profile.email ? (
                      <span className="block truncate text-xs text-[var(--color-muted)]">{profile.email}</span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-xs capitalize text-[var(--color-muted)]">{membership.role}</span>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-[var(--color-muted)]">No client login exists yet.</p>
        )}
        <ClientLoginCreator orgSlug={org.slug} />
      </div>

      <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
        <h2 className="text-sm font-medium">Monthly report</h2>
        {!org.meta_ad_account_id ? (
          <p className="mt-2 text-sm text-[var(--color-muted)]">
            Off. Set the Meta ad account in client settings above to start reading spend.
          </p>
        ) : (
          <>
            <dl className="mt-3 grid grid-cols-[10rem_1fr] gap-y-1 text-sm">
              <dt className="text-[var(--color-muted)]">Ad account</dt>
              <dd className="tabular-nums">{org.meta_ad_account_id}</dd>
              <dt className="text-[var(--color-muted)]">Email on the 9th to</dt>
              <dd>{org.report_email ?? '— (dashboard only)'}</dd>
              <dt className="text-[var(--color-muted)]">Last sync</dt>
              <dd>
                {lastSpendSync ? (
                  <>
                    <span className={lastSpendSync.status === 'ok' ? 'text-emerald-700' : 'text-red-700'}>
                      {lastSpendSync.status === 'ok' ? `OK, ${lastSpendSync.rows_upserted} campaign-days` : `Failed (${lastSpendSync.error_code})`}
                    </span>
                    <span className="text-[var(--color-muted)]">
                      {' · '}
                      {new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: org.timezone }).format(
                        new Date(lastSpendSync.started_at),
                      )}
                    </span>
                  </>
                ) : (
                  'never'
                )}
              </dd>
            </dl>
            {lastSpendSync?.status === 'failed' && lastSpendSync.error_code ? (
              <p className="mt-2 text-xs text-red-700">
                {SPEND_SYNC_HELP[lastSpendSync.error_code] ?? 'Meta refused the request. Check the token and the account access.'}
              </p>
            ) : null}
            {lastSpendSync?.account_currency && lastSpendSync.account_currency !== org.currency ? (
              <p className="mt-2 text-xs text-[var(--color-muted)]">
                The ad account bills in {lastSpendSync.account_currency}; the client records revenue in {org.currency}. The
                report shows both and withholds cost per result rather than converting.
              </p>
            ) : null}
            {lastSpendSync?.account_timezone && lastSpendSync.account_timezone !== org.timezone ? (
              <p className="mt-2 text-xs text-[var(--color-muted)]">
                The ad account&apos;s timezone is {lastSpendSync.account_timezone}, the client&apos;s is {org.timezone}. Spend
                days follow Meta&apos;s calendar, leads follow the client&apos;s, so a month&apos;s edges can differ by a few hours.
              </p>
            ) : null}
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <form action={syncSpendNow}>
                <input type="hidden" name="org" value={org.slug} />
                <button
                  type="submit"
                  className="rounded border border-[var(--color-line)] bg-white px-3 py-2 text-sm font-medium hover:bg-neutral-50"
                >
                  Sync last and this month now
                </button>
              </form>
              <Link href={`/o/${org.slug}/report`} className="text-sm underline underline-offset-4">
                Open the report →
              </Link>
            </div>
          </>
        )}
      </div>

      <TestDataPanel
        orgSlug={org.slug}
        testLeads={testLeadCount ?? 0}
        testOrders={testOrderCount ?? 0}
      />

      <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
        <h2 className="text-sm font-medium">Tracking health</h2>
        {!integration ? (
          <p className="mt-2 text-sm text-[var(--color-muted)]">
            No container configured. Events are recorded and queued, and will send once an
            integration is set — nothing is lost in the meantime.
          </p>
        ) : (
          <>
            <p className="mt-2 text-sm">
              <span
                className={
                  delivery.failed > 0
                    ? 'text-red-700'
                    : integration.enabled
                      ? 'text-emerald-700'
                      : 'text-[var(--color-muted)]'
                }
              >
                {delivery.failed > 0
                  ? 'Failing'
                  : integration.enabled
                    ? 'Delivering'
                    : 'Disabled'}
              </span>
              <span className="text-[var(--color-muted)]">
                {' · '}
                {integration.provider === 'meta_capi'
                  ? `Meta pixel ${integration.meta_pixel_id ?? '—'}`
                  : integration.endpoint_url}
                {integration.test_mode ? ' (test mode)' : ''}
              </span>
            </p>
            <dl className="mt-3 grid grid-cols-[10rem_1fr] gap-y-1 text-sm">
              <dt className="text-[var(--color-muted)]">Delivered</dt>
              <dd className="tabular-nums">{delivery.delivered}</dd>
              <dt className="text-[var(--color-muted)]">Queued</dt>
              <dd className="tabular-nums">{delivery.pending}</dd>
              <dt className="text-[var(--color-muted)]">Failed</dt>
              <dd className="tabular-nums">{delivery.failed}</dd>
              {delivery.unsendable > 0 ? (
                <>
                  <dt className="text-[var(--color-muted)]">Can no longer be sent</dt>
                  <dd className="tabular-nums">{delivery.unsendable}</dd>
                </>
              ) : null}
              <dt className="text-[var(--color-muted)]">Not sent (no consent)</dt>
              <dd className="tabular-nums">{delivery.skipped}</dd>
              <dt className="text-[var(--color-muted)]">Last delivered</dt>
              <dd>
                {lastDeliveredAt
                  ? new Intl.DateTimeFormat('en-GB', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                      timeZone: org.timezone,
                    }).format(new Date(lastDeliveredAt))
                  : '—'}
              </dd>
            </dl>
            {delivery.pending > 0 ? (
              <form action={dispatchPendingDeliveries} className="mt-3">
                <input type="hidden" name="org" value={org.slug} />
                <button
                  type="submit"
                  className="rounded border border-[var(--color-line)] bg-white px-3 py-2 text-sm font-medium hover:bg-neutral-50"
                >
                  Send queued deliveries now
                </button>
              </form>
            ) : null}
            {lastError ? (
              <div className="mt-3">
                <p className="text-xs text-red-700">Last error: {lastError}</p>
                {/* `retryFailedDeliveries` skips permanent failures, so offering
                    the button for one is a button that does nothing. */}
                <form action={retryFailedDeliveries} className="mt-3">
                  <input type="hidden" name="org" value={org.slug} />
                  <button
                    type="submit"
                    className="rounded border border-red-200 bg-white px-3 py-2 text-sm font-medium text-red-800 hover:bg-red-50"
                  >
                    Retry failed deliveries now
                  </button>
                </form>
              </div>
            ) : null}
            {lastUnsendableError ? (
              <p className="mt-3 text-xs text-[var(--color-muted)]">
                {delivery.unsendable === 1 ? 'One conversion was' : `${delivery.unsendable} conversions were`}{' '}
                never accepted and can no longer be sent. Nothing retries them; the
                revenue stays recorded here either way. Last error: {lastUnsendableError}
              </p>
            ) : null}
          </>
        )}
      </div>

      {org.client_type === 'ecommerce' ? <CommerceOrders org={org} admin/> : <>
      <div>
        <h2 className="text-sm font-medium">Conversion signal</h2>
        <p className="mt-1 text-xs text-[var(--color-muted)]">
          Recorded and ready to send. Delivery to Meta and Google is V0.6.
        </p>
        <div className="mt-3 overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <table className="w-full min-w-[28rem] border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--color-line)] text-left text-xs uppercase tracking-wide text-[var(--color-muted)]">
                <th className="px-4 py-3 font-medium">Event</th>
                <th className="px-4 py-3 font-medium">Count</th>
                <th className="px-4 py-3 font-medium">Value</th>
              </tr>
            </thead>
            <tbody>
              {EVENT_SEQUENCE.map((name) => (
                <tr key={name} className="border-b border-[var(--color-line)] last:border-0">
                  <td className="px-4 py-3">{EVENT_LABEL_EN[name]}</td>
                  <td className="px-4 py-3 tabular-nums">{signal.get(name)?.count ?? 0}</td>
                  <td className="px-4 py-3 tabular-nums text-[var(--color-muted)]">
                    {signal.get(name)?.valueMinor
                      ? formatMoney(signal.get(name)!.valueMinor, org.currency, 'en-GB')
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <LeadsTable leads={(leads ?? []) as Lead[]} timezone={org.timezone} />
      </>}

      <DeleteClientPanel
        orgSlug={org.slug}
        orgName={org.name}
        leads={leadCount ?? 0}
        orders={orderCount ?? 0}
        ecommerce={org.client_type === 'ecommerce'}
        managedByPartner={org.managed_by_partner_id !== null}
      />
    </section>
  )
}

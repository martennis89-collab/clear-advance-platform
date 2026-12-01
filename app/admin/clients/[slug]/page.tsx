import { randomUUID } from 'node:crypto'
import { CommerceOrders } from '@/components/CommerceOrders'
import { ClientSettingsForm, CommerceConnectionForm, type CommerceConnectionView } from '@/components/CommerceForms'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { LeadsTable } from '@/components/LeadsTable'
import { Pager } from '@/components/Pager'
import { loadDeliveryHealth, NO_DELIVERIES } from '@/lib/delivery/health'
import { EVENT_LABEL_EN, EVENT_SEQUENCE } from '@/lib/events'
import { loadConversionSignal } from '@/lib/funnel'
import { loadLeadPage } from '@/lib/lead-list'
import { formatMoney } from '@/lib/money'
import { pageParam } from '@/lib/pagination'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Organization } from '@/lib/types'
import { DestinationForm } from '@/components/DestinationForm'
import { EventApprovalForm } from '@/components/EventApprovalForm'
import { ApiKeyMinter } from '@/components/ApiKeyMinter'
import { ClientLoginCreator } from '@/components/ClientLoginCreator'
import { DeleteClientPanel } from '@/components/DeleteClientPanel'
import { TestDataPanel } from '@/components/TestDataPanel'
import {
  dispatchPendingDeliveries,
  retryFailedDeliveries,
} from '@/app/admin/clients/actions'

// Server Actions on this page send conversions to Meta (inline or in after()),
// and an action runs under its page's duration limit. See app/api/v1/outcomes.
export const maxDuration = 60

export const dynamic = 'force-dynamic'

/** One client, seen from the Clear Advance side. Same data, our chrome. */
export default async function AdminClientPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ page?: string }>
}) {
  const { slug } = await params
  const { page } = await searchParams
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
    leadPage,
    signal,
    deliveryHealth,
    { count: testLeadCount },
    { count: testOrderCount },
    { data: integration },
    { count: leadCount },
    { count: orderCount },
  ] = await Promise.all([
    loadLeadPage(supabase, org.id, pageParam(page)),
    // Counted in Postgres (0034), so it keeps counting past 1,000 events.
    loadConversionSignal(supabase, org.id),
    // Counted in Postgres (0036): past 1,000 deliveries the old in-memory
    // tally stopped seeing new failures.
    loadDeliveryHealth(supabase, org.id),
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
        'provider, endpoint_url, secret_hint, enabled, test_mode, meta_pixel_id, meta_capi_token_hint, meta_test_event_code, approved_events, event_policy_approved_at',
      )
      .eq('organization_id', org.id)
      .maybeSingle(),
    // Whole-client totals for the delete panel, test leads included: this is
    // what deleting would destroy, not a statistic.
    supabase
      .from('leads')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', org.id),
    supabase
      .from('commerce_orders')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', org.id),
  ])

  // What we will be able to send to Meta and Google once V0.6 exists. Counts,
  // not charts - this is a readiness check, not reporting.
  // Tracking health, from our own delivery record rather than a vendor's status
  // page: how much of what we recorded actually reached the client's container.
  // Null: the database did not answer. Shown as unavailable, never as healthy.
  const delivery = deliveryHealth ? (deliveryHealth.get(org.id) ?? NO_DELIVERIES) : null
  const { lastDeliveredAt, lastError, lastUnsendableError } = delivery ?? NO_DELIVERIES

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
                  {org.client_type !== 'ecommerce' ? (
            <Link
              href={`/admin/clients/${org.slug}/assistant`}
              className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-1.5"
            >
              Chat assistant
            </Link>
          ) : null}
        </div>
      </div>

      <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5"><ClientSettingsForm org={org}/></div>

      <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
        <h2 className="text-sm font-medium">Destination</h2>
        <DestinationForm orgSlug={org.slug} destination={integration ?? null} />
      </div>

      <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
        <h2 className="text-sm font-medium">Approved events</h2>
        <EventApprovalForm
          orgSlug={org.slug}
          hasDestination={Boolean(integration)}
          approvedEvents={integration ? (integration.approved_events as string[] | null) : null}
          approvedAt={(integration?.event_policy_approved_at as string | null) ?? null}
        />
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

      <TestDataPanel
        orgSlug={org.slug}
        testLeads={testLeadCount ?? 0}
        testOrders={testOrderCount ?? 0}
      />

      <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
        <h2 className="text-sm font-medium">Tracking health</h2>
        {!delivery ? (
          <p className="mt-2 text-sm text-amber-900">
            Delivery health could not be loaded just now. This says nothing about whether
            events are sending; reload in a moment.
          </p>
        ) : !integration ? (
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
                  : integration.enabled && Array.isArray(integration.approved_events) && integration.approved_events.length === 0
                    ? 'Not sending: no events approved'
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
            {integration.enabled && (delivery.stalled ?? 0) > 0 ? (
              <p className="mt-2 rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800" data-testid="delivery-stalled">
                {delivery.stalled} {delivery.stalled === 1 ? 'delivery is' : 'deliveries are'} more than
                15 minutes overdue: the queue is not being drained. Check the per-minute dispatch job
                (Supabase cron and its Vault secrets) and the dispatch logs.
              </p>
            ) : null}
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
          Recorded and ready to send. Delivery to Meta and Google is V0.6. Test leads and
          test orders are not counted.
          {signal ? '' : ' Could not be loaded just now.'}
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
                  <td className="px-4 py-3 tabular-nums">{signal ? signal.get(name)?.count ?? 0 : '—'}</td>
                  <td className="px-4 py-3 tabular-nums text-[var(--color-muted)]">
                    {signal?.get(name)?.valueMinor
                      ? formatMoney(signal.get(name)!.valueMinor, org.currency, 'en-GB')
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {leadPage ? (
        <div className="flex flex-col gap-3">
          <LeadsTable leads={leadPage.leads} timezone={org.timezone} wonWithoutSale={leadPage.wonWithoutSale} />
          <Pager window={leadPage.window} basePath={`/admin/clients/${org.slug}`} />
        </div>
      ) : (
        <p className="text-sm text-amber-900">Leads could not be loaded just now.</p>
      )}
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

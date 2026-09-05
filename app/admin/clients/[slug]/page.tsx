import Link from 'next/link'
import { notFound } from 'next/navigation'
import { LeadsTable } from '@/components/LeadsTable'
import { EVENT_LABEL_EN, EVENT_SEQUENCE } from '@/lib/events'
import { formatMoney } from '@/lib/money'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Lead, Organization, TrackingEvent } from '@/lib/types'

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

  const [{ data: leads }, { data: eventRows }] = await Promise.all([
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
  ])

  // What we will be able to send to Meta and Google once V0.6 exists. Counts,
  // not charts - this is a readiness check, not reporting.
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
      </div>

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
    </section>
  )
}

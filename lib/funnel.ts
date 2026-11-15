import type { SupabaseClient } from '@supabase/supabase-js'
import type { LeadStatus } from '@/lib/types'

/**
 * Dashboard numbers, read from the SQL functions in migration 0034.
 *
 * Every figure is counted in Postgres under the caller's RLS, so it is right
 * past the 1,000-row response cap, excludes test leads, and means the same
 * thing on the clinic's overview and in the admin console.
 *
 * The loaders return `null` when the database could not answer. Callers show
 * that as "unavailable", never as 0: a zero is a fact about the clinic, an
 * error is a fact about us.
 */

export interface FunnelSummary {
  organizationId: string
  /** Real leads; test leads are never included. */
  leads: number
  testLeads: number
  byStatus: Record<LeadStatus, number>
  /** Real leads currently at booked, attended or won. */
  bookedOrLater: number
  won: number
  /** Real leads at won with no active sale: revenue missing, not zero. */
  wonWithoutSale: number
  /** Active sales on real leads, in the organisation's currency. */
  sales: number
  revenueMinor: number
  /** Active sales in another currency, which are not summed into revenue. */
  otherCurrencySales: number
}

type Row = Record<string, string | number | null>

const n = (value: string | number | null | undefined) => Number(value ?? 0)

export function toFunnelSummary(row: Row): FunnelSummary {
  return {
    organizationId: String(row.organization_id),
    leads: n(row.leads),
    testLeads: n(row.test_leads),
    byStatus: {
      new: n(row.status_new),
      contacted: n(row.status_contacted),
      qualified: n(row.status_qualified),
      booked: n(row.status_booked),
      attended: n(row.status_attended),
      won: n(row.status_won),
      lost: n(row.status_lost),
    },
    bookedOrLater: n(row.booked_or_later),
    won: n(row.status_won),
    wonWithoutSale: n(row.won_without_sale),
    sales: n(row.sales),
    revenueMinor: n(row.revenue_minor),
    otherCurrencySales: n(row.other_currency_sales),
  }
}

/**
 * One organisation's summary, every visible organisation's when no id is
 * given (a platform admin sees all of them; anyone else, their own).
 */
export async function loadFunnelSummaries(
  supabase: SupabaseClient,
  organizationId?: string,
): Promise<Map<string, FunnelSummary> | null> {
  const { data, error } = await supabase.rpc('funnel_summary', {
    p_organization_id: organizationId ?? null,
  })
  if (error || !Array.isArray(data)) return null
  return new Map((data as Row[]).map((row) => {
    const summary = toFunnelSummary(row)
    return [summary.organizationId, summary]
  }))
}

export interface SignalTally {
  count: number
  valueMinor: number
}

export async function loadConversionSignal(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<Map<string, SignalTally> | null> {
  const { data, error } = await supabase.rpc('conversion_signal_summary', {
    p_organization_id: organizationId,
  })
  if (error || !Array.isArray(data)) return null
  return new Map((data as Row[]).map((row) => [
    String(row.event_name),
    { count: n(row.events), valueMinor: n(row.value_minor) },
  ]))
}

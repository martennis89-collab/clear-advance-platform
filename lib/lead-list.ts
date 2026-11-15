import type { SupabaseClient } from '@supabase/supabase-js'
import { pageWindow, type PageWindow } from '@/lib/pagination'
import type { Lead } from '@/lib/types'

export interface LeadPage {
  leads: Lead[]
  window: PageWindow
  /** Ids of leads on this page that are Won with no active sale. */
  wonWithoutSale: Set<string>
}

/**
 * One page of an organisation's leads, newest first, for the clinic's list and
 * the admin client page. Test leads are listed (an operator has to be able to
 * find them) and marked in the table; they are kept out of the statistics, not
 * out of sight.
 *
 * Returns null when the database could not answer, so the page can say so
 * instead of showing an empty list as if there were no leads.
 */
export async function loadLeadPage(
  supabase: SupabaseClient,
  organizationId: string,
  requestedPage: number,
): Promise<LeadPage | null> {
  // The eq() is belt and braces: RLS already restricts this to the caller's
  // own organisation. Both layers say the same thing on purpose.
  const { count, error: countError } = await supabase
    .from('leads')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', organizationId)
  if (countError || count === null) return null

  const window = pageWindow(requestedPage, count)
  if (count === 0) return { leads: [], window, wonWithoutSale: new Set() }

  const { data: rows, error } = await supabase
    .from('leads')
    .select('*')
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(window.from, window.to)
  if (error || !rows) return null
  const leads = rows as Lead[]

  const won = leads.filter((lead) => lead.status === 'won').map((lead) => lead.id)
  const withSale = new Set<string>()
  if (won.length > 0) {
    const { data: sales, error: salesError } = await supabase
      .from('sales')
      .select('lead_id')
      .eq('organization_id', organizationId)
      .in('lead_id', won)
      .is('voided_at', null)
    // Without the sales we cannot tell missing revenue from recorded revenue,
    // so mark nothing rather than mark every Won lead.
    if (salesError) return { leads, window, wonWithoutSale: new Set() }
    for (const sale of sales ?? []) withSale.add(sale.lead_id as string)
  }

  return {
    leads,
    window,
    wonWithoutSale: new Set(won.filter((id) => !withSale.has(id))),
  }
}

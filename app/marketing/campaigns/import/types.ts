import type { ParsedPerformanceRow, PerformanceField } from '@/lib/marketing/csv'

/** What the dry run says about a file. Everything the confirmation step needs travels back with it; nothing is stored between the two steps. */
export interface ImportPreview {
  error?: string
  clientId: string
  filename: string
  /** The file as read, carried so the second step imports exactly what was previewed. */
  csv: string
  header: string[]
  mapping: Partial<Record<PerformanceField, number>>
  totalLines: number
  rows: number
  sample: ParsedPerformanceRow[]
  errors: { line: number; message: string }[]
  errorCount: number
  duplicates: number
  missing: PerformanceField[]
  firstDay: string | null
  lastDay: string | null
  spend: number
  campaigns: number
  ads: number
  /** Rows with no ad on them: stored against the campaign only. */
  campaignLevelRows: number
}

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024

export const FIELD_LABELS: Record<PerformanceField, string> = {
  day: 'Day', campaign: 'Campaign name', campaign_id: 'Campaign id', adset: 'Ad set name', ad: 'Ad name', ad_id: 'Ad id',
  spend: 'Amount spent', impressions: 'Impressions', reach: 'Reach', clicks: 'Clicks', landing_views: 'Landing page views', platform_leads: 'Leads (as the platform counts them)',
}

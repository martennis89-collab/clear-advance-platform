import type { LeadStatus, Sale } from '@/lib/types'

/**
 * Revenue rules, in one place so the lead page, the client overview and the
 * admin console cannot disagree.
 *
 * A voided sale stays on record (it was entered, then corrected) but is not
 * revenue. Sales are always > 0 (database check), so "no active sale" means
 * revenue is missing, never a confirmed zero.
 */

/** Only the fields these rules read, so a narrow select satisfies them. */
type SaleFacts = Pick<Sale, 'amount_minor' | 'voided_at'>

export function isActiveSale(sale: SaleFacts): boolean {
  return sale.voided_at === null || sale.voided_at === undefined
}

/** Sum of active sales in minor units. */
export function activeRevenueMinor(sales: readonly SaleFacts[]): number {
  return sales.filter(isActiveSale).reduce((total, sale) => total + sale.amount_minor, 0)
}

/**
 * A lead marked Won with nothing recorded against it. Legitimate (the final
 * amount may still be pending) but never to be shown as if revenue existed.
 */
export function isWonWithoutSale(status: LeadStatus, sales: readonly SaleFacts[]): boolean {
  return status === 'won' && !sales.some(isActiveSale)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * The one-time key a sale form carries. Rendered into the form, so a double
 * click, a browser retry or a resubmitted page all present the same key, and the
 * unique (organization_id, source_system, source_event_id) index turns them into
 * one row. Anything that is not a UUID is ignored rather than trusted.
 */
export function saleFormKey(value: FormDataEntryValue | null): string | null {
  return typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null
}

export const CONSOLE_SOURCE = 'console'

/** Postgres unique_violation. */
export const UNIQUE_VIOLATION = '23505'

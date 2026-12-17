/**
 * Page arithmetic for the lead lists. A list used to stop at 200 rows with no
 * sign that more existed; now every lead is reachable a page at a time.
 */

export const LEADS_PAGE_SIZE = 50

/** `?page=` from the URL: a positive integer, or page 1. */
export function pageParam(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value
  if (!raw || !/^\d{1,6}$/.test(raw)) return 1
  return Math.max(1, Number(raw))
}

export interface PageWindow {
  page: number
  pageCount: number
  /** Inclusive bounds for Supabase's range(). */
  from: number
  to: number
  total: number
}

/**
 * Clamps the requested page to what exists, so a stale link to page 9 of a
 * list that now has 3 pages shows page 3 rather than an empty table (or the
 * range error PostgREST returns past the end).
 */
export function pageWindow(requested: number, total: number, size = LEADS_PAGE_SIZE): PageWindow {
  const pageCount = Math.max(1, Math.ceil(total / size))
  const page = Math.min(Math.max(1, requested), pageCount)
  const from = (page - 1) * size
  return { page, pageCount, from, to: from + size - 1, total }
}

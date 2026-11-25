import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { requireMarketing, type MarketingContext } from './access'
import { MarketingError } from './service'
import type { MktPermission } from './types'

/**
 * The shape every Marketing OS server action has: check who is asking, do the
 * work as them under row level security, and send them back to the page with
 * either nothing, a confirmation or a refusal written for a person.
 *
 * No service role anywhere near this file. If the database refuses, the
 * action fails; there is no second way in.
 */

export const text = (form: FormData, name: string): string => String(form.get(name) ?? '').trim()
export const nullable = (form: FormData, name: string): string | null => text(form, name) || null
export const flag = (form: FormData, name: string): boolean => ['1', 'on', 'true', 'yes'].includes(text(form, name))
export const many = (form: FormData, name: string): string[] => form.getAll(name).map((v) => String(v).trim()).filter(Boolean)
export const lines = (form: FormData, name: string): string[] => text(form, name).split(/[\n,]/).map((s) => s.trim()).filter(Boolean)

export function amount(form: FormData, name: string): number | null {
  const raw = text(form, name).replace(',', '.')
  if (!raw) return null
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) throw new MarketingError(`"${raw}" is not a valid amount.`)
  return n
}

export function integers(form: FormData, name: string): number[] {
  return many(form, name).map(Number).filter((n) => Number.isInteger(n))
}

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s))
export function date(form: FormData, name: string): string | null {
  const raw = text(form, name)
  if (!raw) return null
  if (!isDate(raw)) throw new MarketingError(`"${raw}" is not a date.`)
  return raw
}

/** Only ever send someone back inside the Marketing OS. */
export function safeBack(path: string, fallback = '/marketing'): string {
  return path.startsWith('/marketing') && !path.startsWith('//') && !path.includes('://') ? path : fallback
}

export function withParam(path: string, key: string, value: string): string {
  const [base, hash] = path.split('#')
  const url = new URL(base, 'http://local')
  url.searchParams.delete('error')
  url.searchParams.delete('ok')
  url.searchParams.set(key, value)
  return `${url.pathname}${url.search}${hash ? `#${hash}` : ''}`
}

/**
 * Run one change. `work` may return a path to go to instead of `back` (a newly
 * created record's page) and/or a confirmation to show.
 */
export async function run(
  back: string,
  permission: MktPermission | null,
  work: (context: MarketingContext) => Promise<void | { to?: string; ok?: string }>,
): Promise<never> {
  const context = await requireMarketing()
  let target = safeBack(back)
  let error = ''
  let ok = ''
  try {
    if (permission && !context.can(permission)) throw new MarketingError('Your role does not allow that.')
    const result = await work(context)
    if (result?.to) target = safeBack(result.to, target)
    if (result?.ok) ok = result.ok
  } catch (err) {
    if (err instanceof MarketingError) error = err.message
    else {
      // The message may name a table or column; it never contains patient data, because none is in these tables.
      console.error('[marketing] action failed', err instanceof Error ? err.message : err)
      error = 'That could not be saved.'
    }
  }
  revalidatePath('/marketing', 'layout')
  redirect(error ? withParam(target, 'error', error) : ok ? withParam(target, 'ok', ok) : target)
}

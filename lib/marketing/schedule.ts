import { utcIsoToZonedLocalInput, zonedLocalToUtcIso } from '../datetime'

/**
 * When a scheduled job of the Marketing OS is due. Pure: no database, no
 * clock of its own. The worker is pinged every 15 minutes and asks each job
 * `isDue(job, now)`; after running one it stores `nextDue(job, now)` so the
 * settings page can say when it runs next.
 *
 * Three shapes, exactly one per job (the table's constraints keep it so):
 *
 *   interval_minutes   every N minutes after the last run.
 *   daily_at           once a day at that wall-clock time in `timezone`.
 *   monthly_on         once a month on that day, at daily_at (midnight if none).
 *
 * A job with none of them is manual only: it runs when a person presses
 * "Run now" and never by itself.
 *
 * Everything is measured from the last run, not counted in missed slots. A
 * worker that was down for three days runs a daily job ONCE when it is next
 * pinged, because the question is only "has it run since the latest slot?".
 *
 * Wall-clock times are local to the job's timezone (Europe/Sofia by default),
 * so 08:00 stays 08:00 across both daylight-saving changes. A time that does
 * not exist on the spring-forward day (03:30 in Sofia) runs at the time the
 * clocks jump to; a time that happens twice on the autumn day runs once.
 */

export interface Schedule {
  interval_minutes: number | null
  /** 'HH:MM' or 'HH:MM:SS', as Postgres returns a `time`. */
  daily_at: string | null
  monthly_on: number | null
  timezone: string
  last_run_at: string | null
  /** A run that failed is retried after RETRY_MINUTES instead of waiting for its next slot. */
  last_status?: string | null
}

/**
 * How soon a failed run is tried again: the next ping of the worker. Jobs are
 * idempotent, so a retry repeats nothing that the failed run completed.
 */
export const RETRY_MINUTES = 15

export type ScheduleShape = 'interval' | 'daily' | 'monthly' | 'manual'

const MINUTE = 60_000
const DAY = 86_400_000

export function shapeOf(job: Pick<Schedule, 'interval_minutes' | 'daily_at' | 'monthly_on'>): ScheduleShape {
  if (job.monthly_on) return 'monthly'
  if (job.daily_at) return 'daily'
  if (job.interval_minutes && job.interval_minutes > 0) return 'interval'
  return 'manual'
}

/** 'HH:MM' from 'HH:MM' or 'HH:MM:SS', or null when it is not a time. */
export function hhmm(time: string | null | undefined): string | null {
  const m = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(String(time ?? '').trim())
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null
  return `${m[1]}:${m[2]}`
}

/** True when `timeZone` is a zone this runtime knows. */
export function validTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone }).format(0)
    return true
  } catch {
    return false
  }
}

/** The local calendar day of an instant in `timeZone`, 'YYYY-MM-DD'. */
export function localDay(instant: Date | number, timeZone: string): string {
  return utcIsoToZonedLocalInput(new Date(instant).toISOString(), timeZone)!.slice(0, 10)
}

const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10)

/**
 * The instant at which the wall clock in `timeZone` reads `day` `time`.
 *
 * zonedLocalToUtcIso measures the zone's offset at the reading taken as if it
 * were UTC, which is a few hours away from the real instant; on the two
 * changeover days that can be the wrong side of the change. So the result is
 * read back in the zone and corrected once by the difference. If it still does
 * not read as asked, the time fell in the spring-forward gap, and the corrected
 * instant (the same distance past the jump) is the one used.
 */
export function wallClockToUtc(day: string, time: string, timeZone: string): number {
  const wanted = `${day}T${time}`
  const first = Date.parse(zonedLocalToUtcIso(wanted, timeZone)!)
  const reading = utcIsoToZonedLocalInput(new Date(first).toISOString(), timeZone)!
  if (reading === wanted) return first
  return first + (Date.parse(`${wanted}:00Z`) - Date.parse(`${reading}:00Z`))
}

const daysInMonth = (year: number, month1: number): number => new Date(Date.UTC(year, month1, 0)).getUTCDate()

/** That month's run day: the day asked for, or the month's last day when it is shorter. */
function monthDay(year: number, month1: number, day: number): string {
  const d = Math.min(day, daysInMonth(year, month1))
  return `${year}-${String(month1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** The latest slot at or before `now`, and the first one after it. Interval and manual jobs have no slots. */
export function slots(job: Schedule, now: Date): { previous: number; next: number } | null {
  const shape = shapeOf(job)
  if (shape !== 'daily' && shape !== 'monthly') return null
  const time = hhmm(job.daily_at) ?? '00:00'
  const tz = job.timezone
  const t = now.getTime()
  const today = localDay(now, tz)
  if (shape === 'daily') {
    const at = wallClockToUtc(today, time, tz)
    return at <= t
      ? { previous: at, next: wallClockToUtc(addDays(today, 1), time, tz) }
      : { previous: wallClockToUtc(addDays(today, -1), time, tz), next: at }
  }
  const year = Number(today.slice(0, 4))
  const month = Number(today.slice(5, 7))
  const on = job.monthly_on!
  const prior = month === 1 ? [year - 1, 12] : [year, month - 1]
  const after = month === 12 ? [year + 1, 1] : [year, month + 1]
  const at = wallClockToUtc(monthDay(year, month, on), time, tz)
  return at <= t
    ? { previous: at, next: wallClockToUtc(monthDay(after[0], after[1], on), time, tz) }
    : { previous: wallClockToUtc(monthDay(prior[0], prior[1], on), time, tz), next: at }
}

/** Whether the job should run at `now`. Manual-only jobs are never due by themselves. */
export function isDue(job: Schedule, now: Date): boolean {
  const shape = shapeOf(job)
  if (shape === 'manual') return false
  const last = job.last_run_at ? Date.parse(job.last_run_at) : null
  if (last === null || Number.isNaN(last)) return true
  if (job.last_status === 'failed' && now.getTime() >= last + RETRY_MINUTES * MINUTE) return true
  if (shape === 'interval') return now.getTime() >= last + job.interval_minutes! * MINUTE
  return last < slots(job, now)!.previous
}

/**
 * When the job runs next, as an ISO instant, or null for a manual-only job.
 * A job that is already due is due at its missed slot (or now, if it has never
 * run): the page then says "due now" rather than a time in the future.
 */
export function nextDue(job: Schedule, now: Date): string | null {
  const shape = shapeOf(job)
  if (shape === 'manual') return null
  const last = job.last_run_at ? Date.parse(job.last_run_at) : null
  if (last !== null && !Number.isNaN(last) && job.last_status === 'failed') {
    const retry = last + RETRY_MINUTES * MINUTE
    const regular = nextDue({ ...job, last_status: null }, now)
    return regular && Date.parse(regular) < retry ? regular : new Date(retry).toISOString()
  }
  if (shape === 'interval') {
    if (last === null || Number.isNaN(last)) return now.toISOString()
    return new Date(last + job.interval_minutes! * MINUTE).toISOString()
  }
  const s = slots(job, now)!
  if (last === null || Number.isNaN(last)) return new Date(s.previous).toISOString()
  return new Date(last < s.previous ? s.previous : s.next).toISOString()
}

/** In words, for the settings page: "Every 180 minutes", "Daily at 08:00 (Europe/Sofia)". */
export function describeSchedule(job: Pick<Schedule, 'interval_minutes' | 'daily_at' | 'monthly_on' | 'timezone'>): string {
  const shape = shapeOf(job)
  const time = hhmm(job.daily_at) ?? '00:00'
  if (shape === 'interval') return `Every ${job.interval_minutes} minutes`
  if (shape === 'daily') return `Daily at ${time} (${job.timezone})`
  if (shape === 'monthly') return `Monthly on day ${job.monthly_on} at ${time} (${job.timezone})`
  return 'Manual only'
}

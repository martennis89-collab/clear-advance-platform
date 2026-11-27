import assert from 'node:assert/strict'
import test from 'node:test'
import { RETRY_MINUTES, describeSchedule, isDue, localDay, nextDue, shapeOf, wallClockToUtc, type Schedule } from '../lib/marketing/schedule.ts'

/**
 * When a scheduled job is due. Pure: fixed instants, no database. Sofia is
 * UTC+2 in winter and UTC+3 in summer; in 2026 the clocks go forward on
 * 29 March (03:00 -> 04:00) and back on 25 October (04:00 -> 03:00).
 */

const job = (o: Partial<Schedule>): Schedule => ({ interval_minutes: null, daily_at: null, monthly_on: null, timezone: 'Europe/Sofia', last_run_at: null, ...o })
const at = (iso: string) => new Date(iso)

test('a job with no schedule is manual only: never due, no next time', () => {
  const j = job({ last_run_at: null })
  assert.equal(shapeOf(j), 'manual')
  assert.equal(isDue(j, at('2026-11-26T10:00:00Z')), false)
  assert.equal(nextDue(j, at('2026-11-26T10:00:00Z')), null)
  assert.equal(describeSchedule(j), 'Manual only')
})

test('interval: due when never run, then again only after the interval', () => {
  const j = job({ interval_minutes: 180 })
  assert.equal(isDue(j, at('2026-11-26T10:00:00Z')), true)
  assert.equal(nextDue(j, at('2026-11-26T10:00:00Z')), '2026-11-26T10:00:00.000Z')
  const ran = { ...j, last_run_at: '2026-11-26T10:00:00.000Z' }
  assert.equal(isDue(ran, at('2026-11-26T12:59:59Z')), false)
  assert.equal(isDue(ran, at('2026-11-26T13:00:00Z')), true)
  assert.equal(nextDue(ran, at('2026-11-26T11:00:00Z')), '2026-11-26T13:00:00.000Z')
  assert.equal(describeSchedule(ran), 'Every 180 minutes')
})

test('daily: runs at the local wall-clock time in winter (UTC+2)', () => {
  const j = job({ daily_at: '08:00', last_run_at: '2026-11-25T06:00:00.000Z' }) // ran at 08:00 Sofia yesterday
  assert.equal(isDue(j, at('2026-11-26T05:59:00Z')), false) // 07:59 Sofia
  assert.equal(isDue(j, at('2026-11-26T06:00:00Z')), true) // 08:00 Sofia
  assert.equal(nextDue(j, at('2026-11-26T05:00:00Z')), '2026-11-26T06:00:00.000Z')
  const ran = { ...j, last_run_at: '2026-11-26T06:00:30.000Z' }
  assert.equal(isDue(ran, at('2026-11-26T20:00:00Z')), false)
  assert.equal(nextDue(ran, at('2026-11-26T06:01:00Z')), '2026-11-27T06:00:00.000Z')
  assert.equal(describeSchedule(ran), 'Daily at 08:00 (Europe/Sofia)')
})

test('daily: the same 08:00 local across the spring-forward change, and 05:30 on the day itself', () => {
  // Saturday 28 March is UTC+2; Sunday 29 March is UTC+3.
  assert.equal(new Date(wallClockToUtc('2026-03-28', '08:00', 'Europe/Sofia')).toISOString(), '2026-03-28T06:00:00.000Z')
  assert.equal(new Date(wallClockToUtc('2026-03-29', '08:00', 'Europe/Sofia')).toISOString(), '2026-03-29T05:00:00.000Z')
  assert.equal(new Date(wallClockToUtc('2026-03-29', '05:30', 'Europe/Sofia')).toISOString(), '2026-03-29T02:30:00.000Z')
  // Times just before the change, which a single-pass conversion gets wrong.
  assert.equal(new Date(wallClockToUtc('2026-03-29', '02:30', 'Europe/Sofia')).toISOString(), '2026-03-29T00:30:00.000Z')
  // 03:30 does not exist that night: it runs at 04:30, the same distance past the jump.
  assert.equal(new Date(wallClockToUtc('2026-03-29', '03:30', 'Europe/Sofia')).toISOString(), '2026-03-29T01:30:00.000Z')

  const j = job({ daily_at: '08:00', last_run_at: '2026-03-28T06:00:00.000Z' })
  assert.equal(nextDue(j, at('2026-03-28T12:00:00Z')), '2026-03-29T05:00:00.000Z')
  assert.equal(isDue(j, at('2026-03-29T04:59:00Z')), false)
  assert.equal(isDue(j, at('2026-03-29T05:00:00Z')), true)
})

test('daily: the same 08:00 local across the autumn change; a doubled hour runs once', () => {
  assert.equal(new Date(wallClockToUtc('2026-10-24', '08:00', 'Europe/Sofia')).toISOString(), '2026-10-24T05:00:00.000Z')
  assert.equal(new Date(wallClockToUtc('2026-10-25', '08:00', 'Europe/Sofia')).toISOString(), '2026-10-25T06:00:00.000Z')
  assert.equal(new Date(wallClockToUtc('2026-10-25', '05:30', 'Europe/Sofia')).toISOString(), '2026-10-25T03:30:00.000Z')

  const j = job({ daily_at: '08:00', last_run_at: '2026-10-24T05:00:00.000Z' })
  assert.equal(isDue(j, at('2026-10-25T05:00:00Z')), false) // 07:00 Sofia, winter time again
  assert.equal(isDue(j, at('2026-10-25T06:00:00Z')), true)

  // 03:30 happens twice on 25 October. Whichever instant it is taken as, after one run it is not due again that day.
  const doubled = job({ daily_at: '03:30', last_run_at: null })
  const slot = wallClockToUtc('2026-10-25', '03:30', 'Europe/Sofia')
  const once = { ...doubled, last_run_at: new Date(slot).toISOString() }
  for (const h of ['2026-10-25T01:45:00Z', '2026-10-25T02:30:00Z', '2026-10-25T20:00:00Z']) assert.equal(isDue(once, at(h)), false, h)
  assert.equal(isDue(once, at('2026-10-26T01:30:00Z')), true)
})

test('daily: a missed slot runs once when next pinged, not once per missed day', () => {
  const j = job({ daily_at: '08:15', last_run_at: '2026-11-20T06:15:00.000Z' })
  const late = at('2026-11-26T10:00:00Z') // six days later
  assert.equal(isDue(j, late), true)
  // Due at the missed slot, so the page says "due now".
  assert.equal(nextDue(j, late), '2026-11-26T06:15:00.000Z')
  const caughtUp = { ...j, last_run_at: late.toISOString() }
  assert.equal(isDue(caughtUp, at('2026-11-26T10:15:00Z')), false)
  assert.equal(nextDue(caughtUp, late), '2026-11-27T06:15:00.000Z')
})

test('daily: a job that has never run is due at its latest slot', () => {
  const j = job({ daily_at: '08:00' })
  assert.equal(isDue(j, at('2026-11-26T05:00:00Z')), true)
  assert.equal(nextDue(j, at('2026-11-26T05:00:00Z')), '2026-11-25T06:00:00.000Z')
})

test('monthly: on its day at its time, once; a shorter month runs on its last day', () => {
  const j = job({ monthly_on: 1, daily_at: '08:30', last_run_at: '2026-11-01T06:30:00.000Z' })
  assert.equal(shapeOf(j), 'monthly')
  assert.equal(isDue(j, at('2026-11-30T22:00:00Z')), false) // 00:00 Sofia on 1 December
  assert.equal(isDue(j, at('2026-12-01T06:29:00Z')), false)
  assert.equal(isDue(j, at('2026-12-01T06:30:00Z')), true)
  assert.equal(nextDue(j, at('2026-11-15T12:00:00Z')), '2026-12-01T06:30:00.000Z')
  assert.equal(describeSchedule(j), 'Monthly on day 1 at 08:30 (Europe/Sofia)')
  // Missed on the 1st: runs once on the 5th, then waits for January.
  const ranLate = { ...j, last_run_at: '2026-12-05T09:00:00.000Z' }
  assert.equal(isDue(j, at('2026-12-05T09:00:00Z')), true)
  assert.equal(isDue(ranLate, at('2026-12-20T09:00:00Z')), false)
  assert.equal(nextDue(ranLate, at('2026-12-05T09:00:00Z')), '2027-01-01T06:30:00.000Z')
  // The 31st in a 30-day month and in February.
  const end = job({ monthly_on: 31, daily_at: '09:00', last_run_at: '2026-10-31T07:00:00.000Z' })
  assert.equal(nextDue(end, at('2026-11-10T00:00:00Z')), '2026-11-30T07:00:00.000Z')
  assert.equal(nextDue({ ...end, last_run_at: '2027-01-31T07:00:00.000Z' }, at('2027-02-10T00:00:00Z')), '2027-02-28T07:00:00.000Z')
})

test('the local day is the day in the job\'s zone, not the UTC day', () => {
  assert.equal(localDay(at('2026-11-30T22:30:00Z'), 'Europe/Sofia'), '2026-12-01')
  assert.equal(localDay(at('2026-11-30T21:30:00Z'), 'Europe/Sofia'), '2026-11-30')
})

test('a failed run is retried on the next ping (15 minutes), not left until its next slot', () => {
  assert.equal(RETRY_MINUTES, 15)
  const failed = job({ daily_at: '08:00', last_run_at: '2026-11-26T06:00:00.000Z', last_status: 'failed' })
  assert.equal(isDue(failed, at('2026-11-26T06:14:00Z')), false)
  assert.equal(isDue(failed, at('2026-11-26T06:15:00Z')), true)
  assert.equal(nextDue(failed, at('2026-11-26T06:01:00Z')), '2026-11-26T06:15:00.000Z')
  // The same run, ok: tomorrow.
  assert.equal(isDue({ ...failed, last_status: 'ok' }, at('2026-11-26T06:15:00Z')), false)
  const interval = job({ interval_minutes: 180, last_run_at: '2026-11-26T06:00:00.000Z', last_status: 'failed' })
  assert.equal(nextDue(interval, at('2026-11-26T06:01:00Z')), '2026-11-26T06:15:00.000Z')
  // Manual only stays manual only, failed or not.
  assert.equal(isDue(job({ last_run_at: '2026-11-26T06:00:00.000Z', last_status: 'failed' }), at('2026-11-27T06:00:00Z')), false)
})

test('Europe/Sofia is the zone the defaults are read in: 08:15 is 06:15 UTC in winter and 05:15 UTC in summer', () => {
  const j = job({ daily_at: '08:15' })
  assert.equal(nextDue({ ...j, last_run_at: '2026-11-26T06:15:00.000Z' }, at('2026-11-26T07:00:00Z')), '2026-11-27T06:15:00.000Z')
  assert.equal(nextDue({ ...j, last_run_at: '2026-07-01T05:15:00.000Z' }, at('2026-07-01T07:00:00Z')), '2026-07-02T05:15:00.000Z')
  // Another zone, to show it is the job's zone and not the server's that counts.
  assert.equal(nextDue({ ...j, timezone: 'UTC', last_run_at: '2026-11-26T08:15:00.000Z' }, at('2026-11-26T09:00:00Z')), '2026-11-27T08:15:00.000Z')
})

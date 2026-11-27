import assert from 'node:assert/strict'
import test from 'node:test'
import { compareGroups, dailyEnquiries, dailySpend, funnelStages, loadFunnelDaily, weekOf, weeklyCosts, weeklyOutcomes, weeksOf, type DailyFunnel } from '../lib/marketing/series.ts'
import { as, staff } from './marketing-harness.mts'
import { clinic, database, lead, rows, user } from './followup-harness.mts'

/**
 * The series behind the performance charts, worked by hand, and the
 * count-only function they read enquiries from: counts by day, nothing about
 * anyone, and nothing at all for a clinic's own user.
 */

const day = (d: string, o: Partial<DailyFunnel> = {}): DailyFunnel => ({
  day: d, leads: 0, contacted: 0, qualified: 0, booked: 0, attended: 0, won: 0, lost: 0, sales_count: 0, sales_minor: 0, currency: null, ...o,
})

test('a day with no delivery row is a gap; a day with no enquiry is a zero, and no CRM is no series at all', () => {
  const spend = dailySpend([{ day: '2026-11-02', spend: '10.50' }, { day: '2026-11-02', spend: 4.5 }, { day: '2026-11-04', spend: 20 }], '2026-11-01', '2026-11-04')
  assert.deepEqual(spend, [{ x: '2026-11-01', y: null }, { x: '2026-11-02', y: 15 }, { x: '2026-11-03', y: null }, { x: '2026-11-04', y: 20 }])
  assert.deepEqual(dailyEnquiries([day('2026-11-02', { leads: 3 })], '2026-11-01', '2026-11-03'), [{ x: '2026-11-01', y: 0 }, { x: '2026-11-02', y: 3 }, { x: '2026-11-03', y: 0 }])
  assert.equal(dailyEnquiries(null, '2026-11-01', '2026-11-03'), null)
})

test('weeks start on Monday, and outcomes are summed for the enquiries created in each week', () => {
  assert.equal(weekOf('2026-11-26'), '2026-11-23') // Thursday
  assert.equal(weekOf('2026-11-23'), '2026-11-23') // Monday
  assert.equal(weekOf('2026-11-29'), '2026-11-23') // Sunday
  assert.deepEqual(weeksOf('2026-11-20', '2026-12-01'), ['2026-11-16', '2026-11-23', '2026-11-30'])
  const daily = [day('2026-11-17', { leads: 4, qualified: 2, booked: 1 }), day('2026-11-22', { leads: 1, booked: 1, attended: 1, won: 1 }), day('2026-11-24', { leads: 2 })]
  assert.deepEqual(weeklyOutcomes(daily, '2026-11-16', '2026-11-29'), [
    { week: '2026-11-16', leads: 5, qualified: 2, booked: 2, attended: 1, won: 1 },
    { week: '2026-11-23', leads: 2, qualified: 0, booked: 0, attended: 0, won: 0 },
  ])
})

test('a weekly cost is spend over that week\'s enquiries, and is suppressed below the minimum', () => {
  const spend = [{ day: '2026-11-16', spend: 100 }, { day: '2026-11-20', spend: 140 }, { day: '2026-11-25', spend: 60 }]
  const daily = [day('2026-11-17', { leads: 12, qualified: 6, booked: 3 }), day('2026-11-24', { leads: 4, qualified: 1 })]
  const [first, second] = weeklyCosts(spend, daily, '2026-11-16', '2026-11-29', 5)!
  assert.deepEqual(first, { week: '2026-11-16', spend: 240, cpl: 20, cpql: 40, cpb: null, n: { leads: 12, qualified: 6, booked: 3 }, suppressed: { cpl: false, cpql: false, cpb: true } })
  assert.deepEqual(second, { week: '2026-11-23', spend: 60, cpl: null, cpql: null, cpb: null, n: { leads: 4, qualified: 1, booked: 0 }, suppressed: { cpl: true, cpql: true, cpb: true } })
  // A minimum of zero still never divides by zero.
  assert.equal(weeklyCosts(spend, daily, '2026-11-16', '2026-11-29', 0)![1].cpb, null)
  assert.equal(weeklyCosts(spend, null, '2026-11-16', '2026-11-29', 5), null)
})

test('the funnel gives each stage as a share of the one before, and comparisons say what they rest on', () => {
  const stages = funnelStages({ leads: 40, contacted: 30, qualified: 20, booked: 10, attended: 5, won: 2 })
  assert.deepEqual(stages.map((s) => [s.label, s.value, s.ofPrevious, s.ofFirst]), [
    ['Enquiries', 40, null, null], ['Contacted', 30, 0.75, 0.75], ['Qualified', 20, 20 / 30, 0.5], ['Booked', 10, 0.5, 0.25], ['Attended', 5, 0.5, 0.125], ['Accepted treatment', 2, 0.4, 0.05],
  ])
  assert.deepEqual(funnelStages({ leads: 0, contacted: 0, qualified: 0, booked: 0, attended: 0, won: 0 })[1].ofPrevious, null)
  const c = compareGroups([{ key: 'a', label: 'INV-A01-C01', spend: 300, qualified: 10 }, { key: 'b', label: 'INV-A02-C01', spend: 90, qualified: 3 }, { key: 'c', label: 'INV-A03-C01', spend: 50, qualified: 0 }], 8)
  assert.deepEqual(c.map((x) => [x.label, x.value, x.n, x.small]), [['INV-A01-C01', 30, 10, false], ['INV-A02-C01', 30, 3, true], ['INV-A03-C01', null, 0, true]])
})

test('mkt_funnel_daily counts enquiries by creation day for marketing staff, returns no personal field, and nothing to a clinic user', async () => {
  const db = await database()
  const c = await clinic(db, { module: false })
  await lead(db, c.id, { created_at: '2026-11-10T09:00:00Z' })
  const second = await lead(db, c.id, { created_at: '2026-11-10T15:00:00Z' })
  await lead(db, c.id, { created_at: '2026-11-12T08:00:00Z' })
  await lead(db, c.id, { created_at: '2026-10-01T08:00:00Z' }) // outside the window
  await db.query(`insert into public.lead_status_history (organization_id, lead_id, from_status, to_status) values ($1, $2, 'new', 'qualified')`, [c.id, second])

  const director = await staff(db, 'director')
  const got = await loadFunnelDaily(as(db, director), c.id, '2026-11-01', '2026-11-30')
  assert.deepEqual(got!.map((d) => [d.day, Number(d.leads), Number(d.qualified)]), [['2026-11-10', 2, 1], ['2026-11-12', 1, 0]])

  const { rows: cols } = await db.query<{ name: string }>(`select unnest(proargnames) as name from pg_proc where proname = 'mkt_funnel_daily'`)
  const out = cols.map((c) => c.name).filter((n) => !n.startsWith('p_'))
  assert.deepEqual(out, ['day', 'leads', 'contacted', 'qualified', 'booked', 'attended', 'won', 'lost', 'sales_count', 'sales_minor', 'currency'])
  for (const forbidden of ['id', 'lead_id', 'name', 'phone', 'email', 'phone_e164', 'note', 'answers', 'campaign_ref', 'ad_ref']) assert.ok(!out.includes(forbidden), forbidden)

  // The clinic's own owner is not marketing staff: no rows, whatever the window.
  assert.deepEqual(await loadFunnelDaily(as(db, c.owner), c.id, '2026-11-01', '2026-11-30'), [])
  // A signed-out caller cannot run it at all.
  const anon = await rows(db, `select has_function_privilege('anon', 'public.mkt_funnel_daily(uuid, timestamptz, timestamptz)', 'execute') as ok`)
  assert.deepEqual(anon, [{ ok: false }])
  assert.ok(await user(db))
})

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { FixtureAdLibraryProvider, FixtureAdsProvider, adSetsPage, adsPage, pagedCampaigns, scriptedFetch } from '../lib/marketing/integrations/fixtures.ts'
import { MetaAdsProvider } from '../lib/marketing/integrations/meta.ts'
import { IntegrationError } from '../lib/marketing/integrations/types.ts'
import { nextDue } from '../lib/marketing/schedule.ts'
import { JOBS, runJobs, verifiedConnections, type Adapters, type Connection, type JobReport } from '../lib/marketing/jobs.ts'
import { commerceDatabase } from './commerce-test-db.mts'
import { database, rows, user } from './followup-harness.mts'
import { as, mktClient, staff, type Database } from './marketing-harness.mts'

/**
 * The scheduler on the real migrations: requirements, the claim, finishing,
 * idempotency, the reminders, permissions, and the pg_cron block being a
 * no-op where pg_cron is absent. Jobs run as the worker does (service role)
 * unless a test says otherwise. Outside services are fixtures injected as
 * adapters; any real network call fails the test.
 */

const one = async <T = Record<string, unknown>,>(db: Database, sql: string, args: unknown[] = []): Promise<T> => (await rows<T>(db, sql, args))[0]
const count = async (db: Database, sql: string, args: unknown[] = []): Promise<number> => Number((await one<{ n: number }>(db, `select count(*)::int as n from ${sql}`, args)).n)

function fixtures(o: { meta?: boolean; library?: boolean } = {}): Adapters {
  return {
    meta: () => (o.meta ? { provider: new FixtureAdsProvider(), secrets: [] } : null),
    adLibrary: () => (o.library ? { provider: new FixtureAdLibraryProvider(), secrets: [] } : null),
    configured: (c: Connection) => (c === 'meta' ? Boolean(o.meta) : c === 'adlibrary' ? Boolean(o.library) : false),
  }
}

/** Only these switches on, every schedule as the migration left it, nothing run, nothing locked. */
async function reset(db: Database, enabled: string[]) {
  await db.query(`update public.mkt_automations set enabled = (code = any($1::text[])), last_run_at = null, last_status = null, last_result = null, locked_until = null, next_due_at = null, last_duration_ms = null`, [enabled])
}

/** Fails the test if anything here reaches for the network. */
async function offline<T>(work: () => Promise<T>): Promise<{ value: T; calls: number }> {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => { calls++; throw new Error('no network in this test') }) as typeof fetch
  try {
    return { value: await work(), calls }
  } finally {
    globalThis.fetch = original
  }
}

const find = (reports: JobReport[], code: string) => reports.find((r) => r.code === code)!
type JobRow = { last_run_at: string | null; last_status: string | null; last_result: string | null; next_due_at: string | null; locked_until: string | null; last_duration_ms: number | null }
const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : (v as string | null))
const job = async (db: Database, code: string): Promise<JobRow> => {
  const r = await one<JobRow>(db, `select last_run_at, last_status, last_result, next_due_at, locked_until, last_duration_ms from public.mkt_automations where code = $1`, [code])
  return { ...r, last_run_at: iso(r.last_run_at), next_due_at: iso(r.next_due_at), locked_until: iso(r.locked_until) }
}

test('the migration adds the five jobs beside the eight rules, with their default schedules and requirements', async () => {
  const db = await database()
  const all = await rows<{ code: string; kind: string; interval_minutes: number | null; daily_at: string | null; monthly_on: number | null; requires: string | null; enabled: boolean; timezone: string }>(
    db, `select code, kind, interval_minutes, daily_at::text, monthly_on, requires, enabled, timezone from public.mkt_automations order by code`)
  const by = Object.fromEntries(all.map((r) => [r.code, r]))
  assert.equal(all.length, 13)
  assert.deepEqual(all.map((r) => r.code).sort(), Object.keys(JOBS).sort(), 'every row has code behind it, and every job a row')
  assert.equal(all.filter((r) => r.kind === 'job').length, 5)
  assert.deepEqual([by.meta_sync.interval_minutes, by.meta_sync.requires, by.meta_sync.enabled], [180, 'meta', true])
  assert.deepEqual([by.meta_refresh_14d.daily_at, by.meta_refresh_14d.requires], ['05:30:00', 'meta'])
  assert.equal(by.reminders.daily_at, '08:15:00')
  assert.equal(by.integration_health.interval_minutes, 360)
  assert.equal(by.credential_expiry.daily_at, '07:00:00')
  assert.deepEqual([by.report_period_ended.monthly_on, by.report_period_ended.daily_at], [1, '08:30:00'])
  assert.equal(by.weekly_rhythm.daily_at, '07:30:00')
  for (const code of ['experiment_review_due', 'refresh_opportunities', 'campaign_review_due', 'asset_awaiting_review', 'playbook_update_available', 'sync_failed']) assert.equal(by[code].daily_at, '08:00:00', code)
  assert.ok(all.every((r) => r.timezone === 'Europe/Sofia'))
  // One shape per job, and the floor on intervals, are the database's to enforce.
  assert.equal((await db.query(`update public.mkt_automations set interval_minutes = 15 where code = 'meta_sync'`).then(() => ({ code: 'none' }), (e: { code: string }) => e)).code, '23514')
  assert.equal((await db.query(`update public.mkt_automations set daily_at = '08:00' where code = 'meta_sync'`).then(() => ({ code: 'none' }), (e: { code: string }) => e)).code, '23514')
})

test('a job that needs Meta waits, without advancing, until a LIVE verify is on record; a fixture run never counts', async () => {
  const db = await database()
  const worker = as(db)
  await reset(db, ['meta_sync'])
  const client = await mktClient(db, { name: 'Sync Clinic' })
  await db.query(`update public.mkt_clients set meta_ad_account = 'act_100000000000001' where id = $1`, [client.id])
  const off = await mktClient(db, { name: 'Sync Off Clinic' })
  await db.query(`update public.mkt_clients set meta_ad_account = 'act_100000000000002', meta_sync_enabled = false where id = $1`, [off.id])
  const syncRuns = () => count(db, `public.mkt_sync_runs where kind = 'sync'`)

  // Not configured at all.
  let reports = (await offline(() => runJobs(worker, { adapters: fixtures() }))).value
  assert.deepEqual([find(reports, 'meta_sync').status, find(reports, 'meta_sync').result], ['waiting', 'waiting: meta not configured'])

  // Configured, but only a fixture "verify" exists.
  await db.query(`insert into public.mkt_sync_runs (provider, kind, mode, status) values ('meta', 'verify', 'fixture', 'ok'), ('meta', 'sync', 'fixture', 'ok')`)
  const before = await syncRuns()
  reports = (await offline(() => runJobs(worker, { adapters: fixtures({ meta: true }) }))).value
  assert.deepEqual([find(reports, 'meta_sync').status, find(reports, 'meta_sync').result], ['waiting', 'waiting: meta not verified'])
  assert.equal(await syncRuns(), before, 'nothing synced')
  assert.deepEqual(await job(db, 'meta_sync'), { ...(await job(db, 'meta_sync')), last_run_at: null, last_status: 'waiting', last_result: 'waiting: meta not verified', locked_until: null })
  assert.equal((await verifiedConnections(worker)).has('meta'), false)
  // "Run now" obeys the same rule.
  assert.equal(find((await runJobs(worker, { only: 'meta_sync', adapters: fixtures({ meta: true }) })), 'meta_sync').status, 'waiting')

  // A live verify that FAILED does not count either.
  await db.query(`insert into public.mkt_sync_runs (provider, kind, mode, status, stats) values ('meta', 'verify', 'live', 'failed', '{"error_kind":"auth"}')`)
  assert.equal(find(await runJobs(worker, { adapters: fixtures({ meta: true }) }), 'meta_sync').status, 'waiting')

  // A live, successful verify: now it runs, for the client with sync on and not for the one with it off.
  // A live, successful check the WORKER ran (nobody started it) does not count: the health check cannot switch the sync on.
  await db.query(`insert into public.mkt_sync_runs (provider, kind, mode, status) values ('meta', 'verify', 'live', 'ok')`)
  assert.equal(find(await runJobs(worker, { adapters: fixtures({ meta: true }) }), 'meta_sync').status, 'waiting')
  assert.equal((await verifiedConnections(worker)).has('meta'), false)
  // A person's live, successful verify does.
  await db.query(`insert into public.mkt_sync_runs (provider, kind, mode, status, started_by) values ('meta', 'verify', 'live', 'ok', $1)`, [await staff(db, 'director')])
  const { value, calls } = await offline(() => runJobs(worker, { adapters: fixtures({ meta: true }) }))
  const ran = find(value, 'meta_sync')
  assert.equal(ran.status, 'ok', ran.result ?? '')
  assert.match(ran.result!, /^ok: 1 clients, 1 synced, 0 failed, \d+ figures$/)
  assert.equal(calls, 0)
  assert.equal(await count(db, `public.mkt_sync_runs where kind = 'sync' and client_id = $1 and mode = 'fixture'`, [client.id]), 1)
  assert.equal(await count(db, `public.mkt_sync_runs where client_id = $1`, [off.id]), 0)
  const after = await job(db, 'meta_sync')
  assert.ok(after.last_run_at)
  assert.equal(after.last_status, 'ok')
  assert.equal(Date.parse(after.next_due_at!) - Date.parse(after.last_run_at!), 180 * 60_000)
  // Immediately again: not due for three hours, so nothing happens.
  assert.equal(find(await runJobs(worker, { adapters: fixtures({ meta: true }) }), 'meta_sync').status, 'not_due')
  assert.equal(await count(db, `public.mkt_sync_runs where kind = 'sync' and client_id = $1`, [client.id]), 1)

  // The 14-day refresh passes a 14-day window.
  await reset(db, ['meta_refresh_14d'])
  const refresh = find(await runJobs(worker, { only: 'meta_refresh_14d', adapters: fixtures({ meta: true }), now: new Date('2026-11-26T04:00:00Z') }), 'meta_refresh_14d')
  assert.equal(refresh.status, 'ok', refresh.result ?? '')
  const window = (await one<{ stats: { window: { since: string; until: string } } }>(db, `select stats from public.mkt_sync_runs where kind = 'sync' and client_id = $1 order by started_at desc limit 1`, [client.id])).stats.window
  assert.deepEqual(window, { since: '2026-11-13', until: '2026-11-26' })
})

test('the claim: a second claim gets nothing, a crashed run\'s lock expires, and finishing records the run and releases it', async () => {
  const db = await database()
  const worker = as(db)
  await reset(db, ['reminders'])
  const claim = async () => (await worker.rpc('mkt_claim_job', { p_code: 'reminders', p_lock_minutes: 15 })).data as unknown[]
  assert.equal((await claim()).length, 1)
  assert.equal((await claim()).length, 0, 'two overlapping workers cannot both run it')
  // While it is held, a worker call reports it busy and runs nothing.
  assert.equal(find(await runJobs(worker, { only: 'reminders' }), 'reminders').status, 'busy')
  // The run "crashed": nobody finished it. Its lock expires and the job can be claimed again.
  await db.query(`update public.mkt_automations set locked_until = now() - interval '1 second' where code = 'reminders'`)
  assert.equal((await claim()).length, 1)
  const { error } = await worker.rpc('mkt_finish_job', { p_code: 'reminders', p_status: 'ok', p_result: 'ok: 0 reminded', p_duration_ms: 12, p_next_due: '2026-11-27T06:15:00Z', p_ran_at: '2026-11-26T07:00:00Z' })
  assert.equal(error, null)
  assert.deepEqual(await job(db, 'reminders'), { last_run_at: '2026-11-26T07:00:00.000Z', last_status: 'ok', last_result: 'ok: 0 reminded', next_due_at: '2026-11-27T06:15:00.000Z', locked_until: null, last_duration_ms: 12 })
  assert.equal((await claim()).length, 1, 'released')
  await reset(db, [])
})

test('finishing through runJobs stores status, duration and the next local slot; a run is not repeated before then', async () => {
  const db = await database()
  const worker = as(db)
  await reset(db, ['reminders'])
  const now = new Date('2026-11-26T07:00:00Z') // 09:00 in Sofia; the 08:15 slot has passed
  const [r] = (await runJobs(worker, { now })).filter((x) => x.code === 'reminders')
  assert.equal(r.status, 'ok', r.result ?? '')
  const row = await job(db, 'reminders')
  assert.equal(row.last_status, 'ok')
  assert.equal(row.locked_until, null)
  assert.equal(row.next_due_at, '2026-11-27T06:15:00.000Z')
  assert.ok(Date.parse(row.last_run_at!) >= now.getTime() && Date.parse(row.last_run_at!) < now.getTime() + 60_000)
  assert.ok((row.last_duration_ms ?? -1) >= 0)
  assert.equal(find(await runJobs(worker, { now: new Date('2026-11-26T20:00:00Z') }), 'reminders').status, 'not_due')
  assert.equal(find(await runJobs(worker, { now: new Date('2026-11-27T06:15:00Z'), dryRun: true }), 'reminders').status, 'would_run')
})

test('a disabled job never runs: not on schedule, not with ?job=, and it cannot be claimed', async () => {
  const db = await database()
  const worker = as(db)
  await reset(db, [])
  for (const r of await runJobs(worker, { adapters: fixtures({ meta: true }) })) assert.equal(r.status, 'disabled', r.code)
  assert.equal(find(await runJobs(worker, { only: 'reminders' }), 'reminders').status, 'disabled')
  assert.deepEqual((await worker.rpc('mkt_claim_job', { p_code: 'reminders', p_lock_minutes: 15 })).data, [])
  assert.equal((await job(db, 'reminders')).last_run_at, null)
  await assert.rejects(runJobs(worker, { only: 'no_such_job' }), /No job is called/)
})

test('only the service role or a marketing admin may claim, finish or reschedule a job', async () => {
  const db = await database()
  await reset(db, ['reminders'])
  const director = await staff(db, 'director')
  for (const role of ['strategist', 'producer', 'analyst', 'assistant', 'reviewer'] as const) {
    const me = as(db, await staff(db, role))
    assert.equal((await me.rpc('mkt_claim_job', { p_code: 'reminders', p_lock_minutes: 15 })).error?.code, '42501', role)
    assert.equal((await me.rpc('mkt_finish_job', { p_code: 'reminders', p_status: 'ok', p_result: 'x', p_duration_ms: 1, p_next_due: null, p_ran_at: null })).error?.code, '42501', role)
    assert.deepEqual((await me.from('mkt_automations').update({ daily_at: '03:00' }).eq('code', 'reminders').select()).data, [], role)
    assert.deepEqual((await me.from('mkt_automations').update({ enabled: false }).eq('code', 'reminders').select()).data, [], role)
    await assert.rejects(runJobs(me, { only: 'reminders' }), /claim reminders: 42501/, role)
  }
  // Someone outside marketing altogether.
  assert.equal((await as(db, await user(db)).rpc('mkt_claim_job', { p_code: 'reminders', p_lock_minutes: 15 })).error?.code, '42501')
  assert.equal((await job(db, 'reminders')).last_run_at, null)
  assert.equal((await job(db, 'reminders')).locked_until, null)

  // A director ("Run now" as the signed-in admin, under RLS) can, through the same path.
  const mine = as(db, director)
  const r = find(await runJobs(mine, { only: 'reminders', actor: director }), 'reminders')
  assert.equal(r.status, 'ok', r.result ?? '')
  assert.equal(((await mine.from('mkt_automations').update({ daily_at: '09:00' }).eq('code', 'reminders').select()).data as unknown[]).length, 1)
  await db.query(`update public.mkt_automations set daily_at = '08:15' where code = 'reminders'`)
})

test('reminders: one in-app notification per person per day, for their own tasks and, for approvers, approvals; nothing external', async () => {
  const db = await database()
  const worker = as(db)
  await reset(db, ['reminders'])
  const strategist = await staff(db, 'strategist') // approver
  const producer = await staff(db, 'producer')
  const quiet = await staff(db, 'analyst')
  const gone = await staff(db, 'producer', false)
  const client = await mktClient(db, { name: 'Reminder Clinic' })
  const today = '2026-11-26'
  await db.query(`insert into public.mkt_tasks (client_id, title, due_date, assignee_id, status) values
    ($1, 'Overdue one', '2026-11-20', $2, 'todo'), ($1, 'Overdue two', '2026-11-25', $2, 'doing'), ($1, 'Today', $4, $3, 'todo'),
    ($1, 'Done already', '2026-11-20', $3, 'done'), ($1, 'Later', '2026-12-20', $5, 'todo'), ($1, 'Inactive person', '2026-11-20', $6, 'todo')`,
    [client.id, strategist, producer, today, quiet, gone])
  await db.query(`insert into public.mkt_assets (client_id, title, storage_path, status) values ($1, 'Waiting creative', 'r/1.png', 'in_review')`, [client.id])
  const awaiting = await count(db, `public.mkt_assets where status = 'in_review'`) + await count(db, `public.mkt_briefs where status = 'in_review'`)
    + await count(db, `public.mkt_offers where status = 'in_review'`) + await count(db, `public.mkt_reports where status = 'in_review'`) + await count(db, `public.mkt_campaigns where status = 'awaiting_approval'`)
  const notes = (id: string) => rows<{ title: string; href: string; kind: string }>(db, `select title, href, kind from public.mkt_notifications where user_id = $1 and kind = 'reminder' order by created_at`, [id])
  const now = new Date('2026-11-26T07:00:00Z')

  const first = await offline(() => runJobs(worker, { now, only: 'reminders' }))
  assert.equal(first.calls, 0, 'no network call: in-app only')
  assert.equal(find(first.value, 'reminders').status, 'ok')
  const s = await notes(strategist)
  assert.equal(s.length, 1)
  assert.equal(s[0].title, `Reminder: 2 overdue tasks, ${awaiting} ${awaiting === 1 ? 'item' : 'items'} awaiting approval`)
  assert.equal(s[0].href, '/marketing/my-work')
  assert.deepEqual(await notes(producer), [{ title: 'Reminder: 1 task due today', href: '/marketing/my-work', kind: 'reminder' }])
  assert.deepEqual(await notes(quiet), [], 'a task due later is not a reminder')
  assert.deepEqual(await notes(gone), [], 'an inactive member of staff is not reminded')

  // Run again the same day, twice: nothing new.
  await offline(() => runJobs(worker, { now: new Date('2026-11-26T09:00:00Z'), only: 'reminders' }))
  await offline(() => runJobs(worker, { now: new Date('2026-11-26T21:00:00Z'), only: 'reminders' })) // 23:00 Sofia, still the 26th
  assert.equal((await notes(strategist)).length, 1)
  assert.equal((await notes(producer)).length, 1)
  assert.equal(await count(db, `public.mkt_activity where action = 'automation.reminder_sent' and entity_id = $1`, [producer]), 1)

  // The next local day is a new day: 22:30 UTC on the 26th is 00:30 on the 27th in Sofia.
  await offline(() => runJobs(worker, { now: new Date('2026-11-26T22:30:00Z'), only: 'reminders' }))
  assert.equal((await notes(producer)).length, 2)
  assert.equal((await notes(producer))[1].title, 'Reminder: 1 overdue task')
})

test('integration health checks only what is configured, and a fixture check never makes a connection verified', async () => {
  const db = await database()
  const worker = as(db)
  await reset(db, ['integration_health'])
  const verifies = () => count(db, `public.mkt_sync_runs where kind = 'verify' and (stats ->> 'scheduled') = 'true'`)
  const before = await verifies()
  const none = find((await offline(() => runJobs(worker, { only: 'integration_health', adapters: fixtures() }))).value, 'integration_health')
  assert.deepEqual([none.status, none.result], ['ok', 'ok: nothing configured to check'])
  assert.equal(await verifies(), before, 'nothing set up, nothing recorded, no failed runs')

  await db.query(`delete from public.mkt_sync_runs where provider = 'meta_ad_library'`)
  const both = find((await offline(() => runJobs(worker, { only: 'integration_health', adapters: fixtures({ meta: true, library: true }) }))).value, 'integration_health')
  assert.deepEqual([both.status, both.result], ['ok', 'ok: meta ok, meta_ad_library ok'])
  assert.equal(await verifies(), before + 2)
  assert.deepEqual(await rows(db, `select provider, mode, status from public.mkt_sync_runs where kind = 'verify' and (stats ->> 'scheduled') = 'true' order by provider`),
    [{ provider: 'meta', mode: 'fixture', status: 'ok' }, { provider: 'meta_ad_library', mode: 'fixture', status: 'ok' }])
  assert.equal((await verifiedConnections(worker)).has('adlibrary'), false)
})

test('credential expiry: says the providers do not report it, and tells admins once a day about a failed authentication', async () => {
  const db = await database()
  const worker = as(db)
  await reset(db, ['credential_expiry'])
  const director = await staff(db, 'director')
  const producer = await staff(db, 'producer')
  await db.query(`delete from public.mkt_sync_runs where provider = 'meta_ad_library'`)
  await db.query(`insert into public.mkt_sync_runs (provider, kind, mode, status, started_at) values ('meta_ad_library', 'verify', 'live', 'ok', now() - interval '1 hour')`)
  const quiet = find(await runJobs(worker, { only: 'credential_expiry' }), 'credential_expiry')
  assert.ok(quiet.result!.startsWith('ok: expiry not reported by the provider API'))

  await db.query(`insert into public.mkt_sync_runs (provider, kind, mode, status, stats, error, started_at) values ('meta_ad_library', 'verify', 'live', 'failed', '{"error_kind":"auth"}', 'Authentication failed', now())`)
  const mine = () => count(db, `public.mkt_notifications where user_id = $1 and kind = 'integration' and title like 'The meta ad library credential%'`, [director])
  const now = new Date()
  const r = find(await runJobs(worker, { now, only: 'credential_expiry' }), 'credential_expiry')
  assert.equal(r.status, 'ok')
  assert.match(r.result!, /^ok: expiry not reported by the provider API; 1 failing authentication, 1 notified today$/)
  assert.equal(await mine(), 1)
  assert.equal(await count(db, `public.mkt_notifications where user_id = $1 and title like 'The meta ad library credential%'`, [producer]), 0)
  await runJobs(worker, { now, only: 'credential_expiry' })
  assert.equal(await mine(), 1, 'once per day')
})

test('every job, run twice in a row, makes no duplicate tasks, notifications or figures', async () => {
  const db = await database()
  const worker = as(db)
  await reset(db, Object.keys(JOBS))
  const owner = await staff(db, 'strategist')
  const client = await mktClient(db, { name: 'Twice Clinic' })
  await db.query(`insert into public.mkt_experiments (client_id, title, category, status, review_date, owner_id) values ($1, 'Twice test', 'hook', 'running', '2026-11-30', $2)`, [client.id, owner])
  await db.query(`insert into public.mkt_assets (client_id, title, storage_path, status) values ($1, 'Twice creative', 't/1.png', 'in_review')`, [client.id])
  await db.query(`insert into public.mkt_tasks (client_id, title, due_date, assignee_id) values ($1, 'Twice overdue', '2026-11-28', $2)`, [client.id, owner])
  await db.query(`insert into public.mkt_sync_runs (provider, kind, mode, status, stats, started_at) values ('meta', 'sync', 'live', 'failed', '{"error_kind":"auth"}', '2026-12-01T05:00:00Z')`)
  await db.query(`insert into public.mkt_sync_runs (provider, kind, mode, status, started_at, started_by) values ('meta', 'verify', 'live', 'ok', '2026-11-01T05:00:00Z', $1)`, [await staff(db, 'director')])
  const footprint = async () => ({
    tasks: await count(db, 'public.mkt_tasks'),
    notifications: await count(db, 'public.mkt_notifications'),
    performance: await count(db, 'public.mkt_performance'),
    campaigns: await count(db, 'public.mkt_campaigns'),
    ads: await count(db, 'public.mkt_ads'),
    opportunities: await count(db, `public.mkt_opportunities where status = 'open'`),
  })
  // Tuesday 1 December, 10:00 in Sofia: every job is due, the monthly one included.
  const now = new Date('2026-12-01T08:00:00Z')
  const first = await offline(() => runJobs(worker, { now, adapters: fixtures({ meta: true, library: true }) }))
  assert.equal(first.calls, 0)
  assert.deepEqual(first.value.filter((r) => r.status !== 'ok').map((r) => `${r.code}: ${r.status} ${r.result}`), [])
  const once = await footprint()
  assert.ok(once.tasks > 0 && once.notifications > 0)

  // Everything forgotten as if never run, and run again.
  await db.query(`update public.mkt_automations set last_run_at = null, next_due_at = null`)
  const second = await offline(() => runJobs(worker, { now: new Date('2026-12-01T08:05:00Z'), adapters: fixtures({ meta: true, library: true }) }))
  assert.deepEqual(second.value.filter((r) => r.status !== 'ok').map((r) => r.code), [])
  assert.deepEqual(await footprint(), once)
  // And once more through the schedule alone: nothing is due a minute later.
  const third = await runJobs(worker, { now: new Date('2026-12-01T08:06:00Z'), adapters: fixtures({ meta: true, library: true }) })
  assert.deepEqual(third.filter((r) => r.status !== 'not_due').map((r) => r.code), [])
  assert.deepEqual(await footprint(), once)
})

test('the pg_cron block is a no-op without pg_cron, and the whole of 0039 re-applies without resetting a schedule', async () => {
  const db = await commerceDatabase()
  assert.equal((await db.query(`select 1 from pg_extension where extname in ('pg_cron', 'pg_net')`)).rows.length, 0)
  // The migration never creates or removes a schedule: switching the worker on is a person's act after release (RELEASE.md).
  const file = await readFile('supabase/migrations/0039_marketing_integrity.sql', 'utf8')
  const statements = file.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
  assert.ok(!/cron\.(schedule|unschedule|alter_job)\s*\(/.test(statements), '0039 must not schedule anything')
  assert.equal((await db.query(`select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname = 'marketing_run_from_cron'`)).rows.length, 0)
  // What an administrator changed since the first application.
  await db.query(`update public.mkt_automations set daily_at = null where code = 'experiment_review_due'`)
  await db.query(`update public.mkt_automations set interval_minutes = 240, enabled = false where code = 'meta_sync'`)
  await db.query(`update public.mkt_automations set daily_at = '06:45' where code = 'reminders'`)
  const sql = `${await readFile('supabase/migrations/0038_marketing_os.sql', 'utf8')}\n${await readFile('supabase/migrations/0039_marketing_integrity.sql', 'utf8')}`
  await db.exec(sql)
  await db.exec(sql)
  const by = Object.fromEntries((await db.query<{ code: string; daily_at: string | null; interval_minutes: number | null; enabled: boolean }>(`select code, daily_at::text, interval_minutes, enabled from public.mkt_automations`)).rows.map((r) => [r.code, r]))
  assert.equal(Object.keys(by).length, 13)
  assert.equal(by.experiment_review_due.daily_at, null, 'manual only stays manual only')
  assert.deepEqual([by.meta_sync.interval_minutes, by.meta_sync.enabled], [240, false])
  assert.equal(by.reminders.daily_at, '06:45:00')
  assert.equal(by.refresh_opportunities.daily_at, '08:00:00')
  assert.equal((await db.query(`select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname = 'marketing_run_from_cron'`)).rows.length, 0)
})

test('paused: no job runs, scheduled or by name, nothing is claimed or advanced; resumed, due jobs run once', async () => {
  const db = await database()
  const worker = as(db)
  await reset(db, ['reminders', 'refresh_opportunities'])
  const director = await staff(db, 'director')
  const state = async () => JSON.stringify(await rows(db, `select code, last_run_at::text, last_status, last_result, locked_until::text, next_due_at::text from public.mkt_automations order by code`))
  // A marketing admin pauses (the settings row is configuration: admin only).
  const producer = await staff(db, 'producer')
  assert.deepEqual((await as(db, producer).from('mkt_settings').update({ jobs_paused: true }).eq('id', true).select()).data, [])
  assert.equal(((await as(db, director).from('mkt_settings').update({ jobs_paused: true }).eq('id', true).select()).data as unknown[]).length, 1)
  const before = await state()
  const activity = await count(db, 'public.mkt_activity')
  const now = new Date('2026-11-26T07:00:00Z')
  const scheduled = await runJobs(worker, { now })
  assert.ok(scheduled.every((r) => r.status === 'paused'), JSON.stringify(scheduled.map((r) => r.status)))
  assert.equal(find(await runJobs(worker, { now, only: 'reminders' }), 'reminders').status, 'paused')
  assert.equal(find(await runJobs(as(db, director), { now, only: 'reminders', actor: director }), 'reminders').status, 'paused', '"Run now" is refused too')
  // The database refuses the claim as well, whoever asks.
  assert.deepEqual((await worker.rpc('mkt_claim_job', { p_code: 'reminders', p_lock_minutes: 15 })).data, [])
  assert.deepEqual((await as(db, director).rpc('mkt_claim_job', { p_code: 'reminders', p_lock_minutes: 15 })).data, [])
  assert.equal(await state(), before, 'nothing claimed, run or advanced')
  assert.equal(await count(db, 'public.mkt_activity'), activity)

  await as(db, director).from('mkt_settings').update({ jobs_paused: false }).eq('id', true).select()
  const resumed = await runJobs(worker, { now })
  assert.deepEqual(resumed.filter((r) => r.status === 'ok').map((r) => r.code).sort(), ['refresh_opportunities', 'reminders'])
  const again = await runJobs(worker, { now: new Date('2026-11-26T07:10:00Z') })
  assert.deepEqual(again.filter((r) => r.status === 'ok').map((r) => r.code), [], 'once')
})

test('schedules are editable by an admin and the worker follows the new schedule', async () => {
  const db = await database()
  const worker = as(db)
  await reset(db, ['reminders'])
  const director = as(db, await staff(db, 'director'))
  const now = new Date('2026-11-26T07:00:00Z')
  // Manual only: not due by itself, still runs when asked for.
  assert.equal(((await director.from('mkt_automations').update({ daily_at: null }).eq('code', 'reminders').select()).data as unknown[]).length, 1)
  assert.equal(find(await runJobs(worker, { now }), 'reminders').status, 'not_due')
  assert.equal(find(await runJobs(worker, { now, only: 'reminders' }), 'reminders').status, 'ok')
  // Every 30 minutes, the floor.
  assert.equal((await director.from('mkt_automations').update({ interval_minutes: 29 }).eq('code', 'reminders').select()).error?.code, '23514')
  await director.from('mkt_automations').update({ interval_minutes: 30 }).eq('code', 'reminders').select()
  const ran = Date.parse((await job(db, 'reminders')).last_run_at!)
  assert.equal(find(await runJobs(worker, { now: new Date(ran + 29 * 60_000) }), 'reminders').status, 'not_due')
  assert.equal(find(await runJobs(worker, { now: new Date(ran + 30 * 60_000) }), 'reminders').status, 'ok')
  // Daily at another local time, in Europe/Sofia.
  await director.from('mkt_automations').update({ interval_minutes: null, daily_at: '10:00' }).eq('code', 'reminders').select()
  const row = await one<{ timezone: string; daily_at: string }>(db, `select timezone, daily_at::text from public.mkt_automations where code = 'reminders'`)
  assert.deepEqual(row, { timezone: 'Europe/Sofia', daily_at: '10:00:00' })
  assert.equal(nextDue({ interval_minutes: null, daily_at: '10:00', monthly_on: null, timezone: 'Europe/Sofia', last_run_at: '2026-11-26T09:00:00Z' }, new Date('2026-11-26T09:00:00Z')), '2026-11-27T08:00:00.000Z')
  await db.query(`update public.mkt_automations set daily_at = '08:15', interval_minutes = null where code = 'reminders'`)
})

test('a failed job is recorded as a code with an activity row, its lock released, and the next ping retries it without duplicating work', async () => {
  const db = await database()
  const worker = as(db)
  await reset(db, ['meta_sync'])
  await db.query(`insert into public.mkt_sync_runs (provider, kind, mode, status, started_by) values ('meta', 'verify', 'live', 'ok', $1)`, [await staff(db, 'director')])
  const broken: Adapters = { ...fixtures({ meta: true }), meta: () => { throw new IntegrationError('network', 'The provider could not be reached at secret-host.example') } }
  const now = new Date()
  const r = find(await runJobs(worker, { now, adapters: broken }), 'meta_sync')
  assert.deepEqual([r.status, r.result], ['failed', 'failed: network'])
  const row = await job(db, 'meta_sync')
  assert.deepEqual([row.last_status, row.last_result, row.locked_until], ['failed', 'failed: network', null])
  assert.ok(!row.last_result!.includes('secret-host'), 'a code, never the message')
  assert.equal(await count(db, `public.mkt_activity where action = 'automation.job_failed' and (detail ->> 'code') = 'meta_sync' and (detail ->> 'error') = 'network'`), 1)
  // Lock released: claimable at once.
  assert.equal(((await worker.rpc('mkt_claim_job', { p_code: 'meta_sync', p_lock_minutes: 15 })).data as unknown[]).length, 1)
  await db.query(`update public.mkt_automations set locked_until = null where code = 'meta_sync'`)
  // Not before the next ping; at the next ping it runs again, and works.
  const last = Date.parse(row.last_run_at!)
  assert.equal(find(await runJobs(worker, { now: new Date(last + 10 * 60_000), adapters: fixtures({ meta: true }) }), 'meta_sync').status, 'not_due')
  const syncs = await count(db, `public.mkt_sync_runs where kind = 'sync'`)
  const retry = find(await runJobs(worker, { now: new Date(last + 15 * 60_000), adapters: fixtures({ meta: true }) }), 'meta_sync')
  assert.equal(retry.status, 'ok', retry.result ?? '')
  const perf = await count(db, 'public.mkt_performance')
  const clients = await count(db, `public.mkt_clients where meta_ad_account is not null and status <> 'archived' and meta_sync_enabled`)
  assert.equal(await count(db, `public.mkt_sync_runs where kind = 'sync'`), syncs + clients)
  // A forced second run writes no figure twice.
  await runJobs(worker, { only: 'meta_sync', adapters: fixtures({ meta: true }) })
  assert.equal(await count(db, 'public.mkt_performance'), perf)
})

test('no job sends anything to an ad platform: the live Meta adapter, driven by the jobs, makes GET requests only', async () => {
  const db = await database()
  const worker = as(db)
  await reset(db, ['meta_sync', 'meta_refresh_14d', 'integration_health', 'credential_expiry'])
  await db.query(`insert into public.mkt_sync_runs (provider, kind, mode, status, started_by) values ('meta', 'verify', 'live', 'ok', $1)`, [await staff(db, 'director')])
  const { fetchImpl, calls } = scriptedFetch((url) => {
    const path = url.pathname
    if (path.endsWith('/me')) return { status: 200, body: { id: '1', name: 'System user' } }
    if (path.endsWith('/me/permissions')) return { status: 200, body: { data: [{ permission: 'ads_read', status: 'granted' }] } }
    if (path.endsWith('/campaigns')) return pagedCampaigns(url)
    if (path.endsWith('/adsets')) return adSetsPage
    if (path.endsWith('/ads')) return adsPage
    if (path.endsWith('/insights')) return { status: 200, body: { data: [], paging: { cursors: { before: 'a', after: 'b' } } } }
    return { status: 200, body: { id: 'act_100000000000001', name: 'Account', account_status: 1, currency: 'EUR' } }
  })
  const live = new MetaAdsProvider({ token: 'test-token', version: 'v99.0', base: 'https://graph.fixture.test', fetchImpl, sleep: async () => {}, retries: 0 })
  const adapters: Adapters = { meta: () => ({ provider: live, secrets: ['test-token'] }), adLibrary: () => null, configured: (c) => c === 'meta' }
  const reports = await runJobs(worker, { adapters })
  for (const code of ['meta_sync', 'meta_refresh_14d', 'integration_health', 'credential_expiry']) assert.equal(find(reports, code).status, 'ok', `${code}: ${find(reports, code).result}`)
  assert.ok(calls.length > 0, 'the jobs did call Meta')
  assert.deepEqual([...new Set(calls.map((c) => c.method))], ['GET'])
  assert.ok(calls.every((c) => c.body === null), 'no request carried a body')
  // The adapter has no method that could write: its surface is reads.
  const methods = Object.getOwnPropertyNames(MetaAdsProvider.prototype).filter((m) => m !== 'constructor' && !m.startsWith('get') && m !== 'all' && m !== 'paged')
  assert.deepEqual(methods.filter((m) => /create|update|delete|publish|pause|budget|post|send/i.test(m)), [])
})

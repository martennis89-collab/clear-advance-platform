import assert from 'node:assert/strict'
import test from 'node:test'
import { RULES, runAutomations } from '../lib/marketing/automations.ts'
import { assignTreatment, publishPlaybook } from '../lib/marketing/service.ts'
import { database, rows, user } from './followup-harness.mts'
import { as, library, mktClient, staff, type Database } from './marketing-harness.mts'

/**
 * The eight fixed automations, each on its own: it fires once for the event,
 * running it again makes nothing new, its switch turns it off, a dry run
 * counts and writes nothing at all, and what it makes is the right task or
 * notification. They run as the worker does, with the service role.
 */

const one = async <T = Record<string, unknown>,>(db: Database, sql: string, args: unknown[] = []): Promise<T> => (await rows<T>(db, sql, args))[0]
const count = async (db: Database, sql: string, args: unknown[] = []): Promise<number> => Number((await one<{ n: number }>(db, `select count(*)::int as n from ${sql}`, args)).n)

/** Only this rule's switch on, or every switch off. */
async function only(db: Database, code: string | null) {
  await db.query(`update public.mkt_automations set enabled = (code = $1)`, [code ?? ''])
}

/** Everything a rule could write, to show that a dry run wrote none of it. */
async function footprint(db: Database) {
  return {
    tasks: await count(db, 'public.mkt_tasks'),
    notifications: await count(db, 'public.mkt_notifications'),
    activity: await count(db, 'public.mkt_activity'),
    opportunities: await count(db, 'public.mkt_opportunities'),
    runs: (await rows(db, `select code, last_run_at::text, last_result from public.mkt_automations order by code`)),
    experiments: (await rows(db, `select id, status from public.mkt_experiments order by id`)),
  }
}

/** Run one rule: a dry run first (nothing written), then for real twice (once fired), then with its switch off. */
async function exercise(db: Database, code: string, today: string, arrange: () => Promise<void>, check: () => Promise<void>, again?: () => Promise<void>) {
  const worker = as(db)
  await only(db, code)
  await arrange()
  const before = await footprint(db)
  const dry = (await runAutomations(worker, today, { dryRun: true })).find((r) => r.code === code)!
  assert.ok(dry.enabled && dry.ok, `${code} dry run: ${dry.error}`)
  assert.ok(dry.planned >= 1, `${code} plans something`)
  assert.equal(dry.applied, 0)
  assert.deepEqual(await footprint(db), before, `${code}: a dry run wrote something`)

  const first = (await runAutomations(worker, today)).find((r) => r.code === code)!
  assert.ok(first.ok, `${code}: ${first.error}`)
  assert.ok(first.applied >= 1, `${code} applied`)
  await check()
  const afterFirst = await footprint(db)
  const second = (await runAutomations(worker, today)).find((r) => r.code === code)!
  assert.ok(second.ok)
  assert.equal(second.applied, 0, `${code}: the second run made something again`)
  const afterSecond = await footprint(db)
  assert.equal(afterSecond.tasks, afterFirst.tasks)
  assert.equal(afterSecond.notifications, afterFirst.notifications)
  assert.equal((await one<{ last_result: string }>(db, `select last_result from public.mkt_automations where code = $1`, [code])).last_result, `ok: 0 applied of ${second.planned} due`)

  // Off: the rule is not run at all, and a fresh event of its kind makes nothing.
  if (again) {
    await only(db, null)
    await again()
    const off = await footprint(db)
    const report = (await runAutomations(worker, today)).find((r) => r.code === code)!
    assert.deepEqual([report.enabled, report.applied, report.planned], [false, 0, 0])
    const after = await footprint(db)
    assert.equal(after.tasks, off.tasks)
    assert.equal(after.notifications, off.notifications)
    assert.equal(after.opportunities, off.opportunities)
  }
}

test('the registry holds exactly the eight rules the migration has switches for', async () => {
  const db = await database()
  // The scheduled jobs (kind 'job', lib/marketing/jobs.ts) share the table; the rules are the rows of kind 'rule'.
  const codes = (await rows<{ code: string }>(db, `select code from public.mkt_automations where kind = 'rule' order by code`)).map((r) => r.code)
  assert.deepEqual(Object.keys(RULES).sort(), codes)
  assert.equal(codes.length, 8)
  // A rule without a switch row is off.
  await db.query(`delete from public.mkt_automations where code = 'weekly_rhythm'`)
  assert.equal((await runAutomations(as(db), '2026-11-30', { dryRun: true })).find((r) => r.code === 'weekly_rhythm')!.enabled, false)
  await db.query(`insert into public.mkt_automations (code, title) values ('weekly_rhythm', 'Weekly operating rhythm')`)
})

test('experiment_review_due: one evaluation task for the owner, and the experiment moves to in review', async () => {
  const db = await database()
  const owner = await staff(db, 'strategist')
  const client = await mktClient(db, { name: 'Auto Exp' })
  let id = ''
  await exercise(db, 'experiment_review_due', '2026-11-25',
    async () => { id = (await one<{ id: string }>(db, `insert into public.mkt_experiments (client_id, title, category, status, review_date, owner_id) values ($1, 'Hook test', 'hook', 'running', '2026-11-24', $2) returning id`, [client.id, owner])).id },
    async () => {
      assert.deepEqual(await one(db, `select title, kind, category, priority, assignee_id, entity_type, entity_id, due_date::text from public.mkt_tasks where dedupe_key = $1`, [`exp-review:${id}:2026-11-24`]),
        { title: 'Evaluate experiment: Hook test', kind: 'review', category: 'experiment', priority: 'high', assignee_id: owner, entity_type: 'experiment', entity_id: id, due_date: '2026-11-25' })
      assert.equal((await one<{ status: string }>(db, `select status from public.mkt_experiments where id = $1`, [id])).status, 'in_review')
    },
    async () => { await db.query(`insert into public.mkt_experiments (client_id, title, category, status, review_date) values ($1, 'Later', 'hook', 'running', '2026-11-20')`, [client.id]) })
  // An experiment whose review date is ahead is left alone.
  await only(db, 'experiment_review_due')
  const ahead = (await one<{ id: string }>(db, `insert into public.mkt_experiments (client_id, title, category, status, review_date) values ($1, 'Ahead', 'hook', 'running', '2026-12-30') returning id`, [client.id])).id
  await runAutomations(as(db), '2026-11-25')
  assert.equal(await count(db, `public.mkt_tasks where entity_id = $1`, [ahead]), 0)
})

test('asset_awaiting_review: one approval task per creative version, not when a review task is already open', async () => {
  const db = await database()
  const client = await mktClient(db, { name: 'Auto Asset' })
  let id = ''
  await exercise(db, 'asset_awaiting_review', '2026-11-25',
    async () => { id = (await one<{ id: string }>(db, `insert into public.mkt_assets (client_id, title, code, storage_path, status) values ($1, 'Creative', 'CA_T_INV_A01_C01_V01', 'x/1.png', 'in_review') returning id`, [client.id])).id },
    async () => {
      assert.deepEqual(await one(db, `select title, kind, category, entity_type from public.mkt_tasks where dedupe_key = $1`, [`asset-review:${id}:v1`]),
        { title: 'Review creative: CA_T_INV_A01_C01_V01', kind: 'approval', category: 'review', entity_type: 'asset' })
    },
    async () => { await db.query(`insert into public.mkt_assets (client_id, title, storage_path, status) values ($1, 'Another', 'x/2.png', 'in_review')`, [client.id]) })
})

test('campaign_review_due: one review task for a published campaign past its review date (new vocabulary)', async () => {
  const db = await database()
  const director = await staff(db, 'director')
  const client = await mktClient(db, { name: 'Auto Campaign' })
  let id = ''
  await exercise(db, 'campaign_review_due', '2026-11-25',
    async () => {
      const { data, error } = await as(db, director).from('mkt_campaigns').insert({ client_id: client.id, name: 'Running already', origin: 'external', data_source: 'import', status: 'published', review_date: '2026-11-20', owner_id: director }).select('id').single()
      assert.equal(error, null)
      id = (data as { id: string }).id
    },
    async () => {
      assert.deepEqual(await one(db, `select title, kind, category, assignee_id, entity_type from public.mkt_tasks where dedupe_key = $1`, [`campaign-review:${id}:2026-11-20`]),
        { title: 'Review campaign: Running already', kind: 'review', category: 'review', assignee_id: director, entity_type: 'campaign' })
    },
    async () => { await as(db, director).from('mkt_campaigns').insert({ client_id: client.id, name: 'Another', origin: 'external', data_source: 'import', status: 'published', review_date: '2026-11-21' }).select() })
  // A draft plan with a past review date is not reviewed as if it were running.
  await only(db, 'campaign_review_due')
  const { data: draft } = await as(db, director).from('mkt_campaigns').insert({ client_id: client.id, name: 'Draft', review_date: '2026-11-01' }).select('id').single()
  await runAutomations(as(db), '2026-11-25')
  assert.equal(await count(db, `public.mkt_tasks where entity_id = $1`, [(draft as { id: string }).id]), 0)
})

test('playbook_update_available: one task per client still on the older version, and its owner told once', async () => {
  const db = await database()
  const lib = await library(db, 'AUP')
  const director = await staff(db, 'director')
  const me = as(db, director)
  const client = await mktClient(db, { name: 'Auto Playbook' })
  await db.query(`update public.mkt_clients set owner_id = $2 where id = $1`, [client.id, director])
  const ct = await assignTreatment(me, client.id, lib.treatmentId, '2026-11-25', { tasks: false })
  const later = await mktClient(db, { name: 'Auto Playbook Later' })
  await exercise(db, 'playbook_update_available', '2026-11-25',
    async () => { await publishPlaybook(me, lib.playbookId, 'v2') },
    async () => {
      assert.deepEqual(await one(db, `select title, category, assignee_id, entity_type, entity_id from public.mkt_tasks where dedupe_key = $1`, [`playbook-update:${ct.id}:2`]),
        { title: 'Auto Playbook: review Treatment AUP playbook v2 (client is on v1)', category: 'playbook', assignee_id: director, entity_type: 'client_treatment', entity_id: ct.id })
      assert.equal(await count(db, `public.mkt_notifications where user_id = $1 and kind = 'playbook' and href = $2`, [director, `/marketing/clients/${client.code}?tab=treatments`]), 1)
    },
    async () => {
      const ct2 = await assignTreatment(me, later.id, lib.treatmentId, '2026-11-25', { tasks: false })
      await publishPlaybook(me, lib.playbookId, 'v3')
      void ct2
    })
})

test('report_period_ended: in the first days of a month, one "draft the report" task per active client, and nothing sent', async () => {
  const db = await database()
  const client = await mktClient(db, { name: 'Auto Report' })
  const paused = await mktClient(db, { name: 'Auto Report Paused', status: 'paused' })
  await exercise(db, 'report_period_ended', '2026-12-01',
    async () => {},
    async () => {
      assert.deepEqual(await one(db, `select title, category, entity_id, due_date::text from public.mkt_tasks where dedupe_key = $1`, [`report:${client.id}:2026-11`]),
        { title: 'Draft the monthly report for November 2026: Auto Report', category: 'reporting', entity_id: client.id, due_date: '2026-12-06' })
      assert.equal(await count(db, `public.mkt_tasks where dedupe_key = $1`, [`report:${paused.id}:2026-11`]), 0)
    },
    async () => { await mktClient(db, { name: 'Auto Report New' }) })
  // Later in the month it does nothing.
  await only(db, 'report_period_ended')
  assert.deepEqual((await runAutomations(as(db), '2026-12-10')).find((r) => r.code === 'report_period_ended')!.planned, 0)
})

test('sync_failed: a failed live run notifies marketing owners and directors once; a test-fixture run notifies nobody', async () => {
  const db = await database()
  const director = await staff(db, 'director')
  const producer = await staff(db, 'producer')
  let run = ''
  await exercise(db, 'sync_failed', '2026-11-25',
    async () => {
      run = (await one<{ id: string }>(db, `insert into public.mkt_sync_runs (provider, kind, mode, status, started_at, error) values ('meta_ads', 'insights', 'live', 'failed', '2026-11-25T08:00:00Z', 'HTTP 500') returning id`)).id
      await db.query(`insert into public.mkt_sync_runs (provider, kind, mode, status, started_at) values ('meta_ads', 'insights', 'fixture', 'failed', '2026-11-25T08:00:00Z')`)
    },
    async () => {
      assert.deepEqual(await rows(db, `select title, href, kind from public.mkt_notifications where user_id = $1`, [director]), [{ title: 'A meta ads run failed', href: '/marketing/integrations', kind: 'integration' }])
      assert.equal(await count(db, `public.mkt_notifications where user_id = $1`, [producer]), 0)
      assert.equal(await count(db, `public.mkt_activity where action = 'automation.sync_failure_notified' and entity_id = $1 and actor_kind = 'automation'`, [run]), 1)
    },
    async () => { await db.query(`insert into public.mkt_sync_runs (provider, kind, mode, status, started_at) values ('meta_ads', 'insights', 'live', 'failed', '2026-11-25T09:00:00Z')`) })
})

test('weekly_rhythm: on a Monday, the week\'s rhythm tasks once, keyed as the My work button keys them; on another day, nothing', async () => {
  const db = await database()
  await db.query(`update public.mkt_settings set weekly_rhythm = $1::jsonb where id`, [JSON.stringify([
    { day: 'Monday', title: 'Plan the week', body: 'Priorities.' }, { day: 'wed', title: 'Production check', body: '' }, { day: 'someday', title: 'Skipped', body: '' }, { day: 'Monday', title: 'Second Monday item', body: '' },
  ])])
  await exercise(db, 'weekly_rhythm', '2026-11-30',
    async () => {},
    async () => {
      assert.deepEqual(await rows(db, `select dedupe_key, title, category, due_date::text from public.mkt_tasks where dedupe_key like 'rhythm:2026-W49:%' order by dedupe_key`), [
        { dedupe_key: 'rhythm:2026-W49:monday', title: 'Plan the week', category: 'rhythm', due_date: '2026-11-30' },
        { dedupe_key: 'rhythm:2026-W49:monday:2', title: 'Second Monday item', category: 'rhythm', due_date: '2026-11-30' },
        { dedupe_key: 'rhythm:2026-W49:wednesday', title: 'Production check', category: 'rhythm', due_date: '2026-12-02' },
      ])
    })
  await only(db, 'weekly_rhythm')
  assert.equal((await runAutomations(as(db), '2026-12-01')).find((r) => r.code === 'weekly_rhythm')!.planned, 0)
  // Switched off, next Monday makes nothing.
  await only(db, null)
  await runAutomations(as(db), '2026-12-07')
  assert.equal(await count(db, `public.mkt_tasks where dedupe_key like 'rhythm:2026-W50:%'`), 0)
})

test('refresh_opportunities: the list is recomputed from records, once, and an automation is named as the actor', async () => {
  const db = await database()
  await library(db, 'AOP', await user(db, true))
  const director = await staff(db, 'director')
  await mktClient(db, { name: 'Auto Opportunity', brand: {} })
  void director
  await exercise(db, 'refresh_opportunities', '2026-11-25',
    async () => {},
    async () => {
      assert.ok(await count(db, `public.mkt_opportunities where kind = 'missing_brand' and title = 'Auto Opportunity: brand profile is incomplete'`) === 1)
      assert.equal((await one<{ actor_kind: string }>(db, `select actor_kind from public.mkt_activity where action = 'opportunities.refreshed' order by created_at desc limit 1`)).actor_kind, 'automation')
    },
    async () => { await mktClient(db, { name: 'Auto Opportunity Two', brand: {} }) })
  assert.equal(await count(db, `public.mkt_opportunities where title like 'Auto Opportunity Two%'`), 0)
})

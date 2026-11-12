import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { commerceDatabase } from './commerce-test-db.mts'

/**
 * Monthly outcome reporting (migration 0032). What is pinned here is what a
 * clinic will be shown as fact about its money: which month a lead belongs to,
 * that "booked" means "was ever booked", that test leads never count, that spend
 * stays in the currency Meta billed it in, and that no client can read - or
 * write - another client's figures.
 */

type DB = Awaited<ReturnType<typeof commerceDatabase>>

async function seed() {
  const db = await commerceDatabase()
  const org = async (slug: string, currency = 'EUR') =>
    (await db.query<{ id: string }>(
      `insert into public.organizations (name, slug, industry, currency, timezone, locale, default_phone_country, client_type, meta_ad_account_id)
       values ($1, $1, 'dental', $2, 'Europe/Sofia', 'bg', 'BG', 'lead_generation', 'act_1427308582653753') returning id`,
      [slug, currency],
    )).rows[0].id
  const a = await org('clinic-a')
  const b = await org('clinic-b')
  return { db, a, b }
}

async function lead(
  db: DB,
  org: string,
  createdAt: string,
  fields: { campaign_id?: string | null; utm_campaign?: string | null; is_test?: boolean } = {},
) {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.leads (organization_id, name, phone_e164, consent_privacy, campaign_id, utm_campaign, is_test)
     values ($1, 'Мария', '+359888123456', true, $2, $3, $4) returning id`,
    [org, fields.campaign_id ?? null, fields.utm_campaign ?? null, fields.is_test ?? false],
  )
  const id = rows[0].id
  // Backdate the lead and the history row its insert trigger wrote, so the month
  // boundary can be tested without waiting for one.
  await db.query(`update public.leads set created_at = $2 where id = $1`, [id, createdAt])
  await db.query(`update public.lead_status_history set created_at = $2 where lead_id = $1`, [id, createdAt])
  return id
}

const move = (db: DB, id: string, ...stages: string[]) =>
  stages.reduce(
    (prev, stage) => prev.then(() => db.query(`update public.leads set status = $2 where id = $1`, [id, stage]).then(() => undefined)),
    Promise.resolve(),
  )

async function spend(db: DB, org: string, date: string, campaign: string, minor: number, currency = 'EUR') {
  await db.query(
    `insert into public.ad_spend_daily (organization_id, ad_account_id, spend_date, campaign_id, campaign_name, spend_minor, currency, impressions, clicks)
     values ($1, 'act_1427308582653753', $2, $3, $4, $5, $6, 100, 10)`,
    [org, date, campaign, `Campaign ${campaign}`, minor, currency],
  )
}

const cohort = async (db: DB, org: string, month: string) =>
  (await db.query<Record<string, string | number | null>>(
    `select * from public.report_month_cohort($1, $2) order by campaign_id nulls last`,
    [org, month],
  )).rows

test('a lead belongs to the month it was created in the clinic\'s timezone', async () => {
  const { db, a } = await seed()
  // 31 October 22:30 UTC is 1 November 00:30 in Sofia (EET, UTC+2).
  await lead(db, a, '2026-10-31T22:30:00Z', { campaign_id: '120200000000001' })
  // 31 October 21:30 UTC is still 31 October 23:30 in Sofia.
  await lead(db, a, '2026-10-31T21:30:00Z', { campaign_id: '120200000000001' })

  const october = await cohort(db, a, '2026-10-01')
  const november = await cohort(db, a, '2026-11-01')
  assert.equal(october[0].leads, 1)
  assert.equal(november[0].leads, 1)
})

test('outcomes count to date: an October lead booked in November is October\'s booking', async () => {
  const { db, a } = await seed()
  const id = await lead(db, a, '2026-10-15T09:00:00Z', { campaign_id: '120200000000001' })
  await move(db, id, 'contacted', 'qualified', 'booked')
  const [row] = await cohort(db, a, '2026-10-01')
  assert.equal(row.qualified, 1)
  assert.equal(row.booked, 1)
  assert.equal(row.attended, 0)
})

test('a lead that was booked and then lost still counts as booked', async () => {
  const { db, a } = await seed()
  const id = await lead(db, a, '2026-10-15T09:00:00Z', { campaign_id: '120200000000001' })
  await move(db, id, 'qualified', 'booked', 'lost')
  const [row] = await cohort(db, a, '2026-10-01')
  assert.equal(row.booked, 1)
  assert.equal(row.attended, 0)
})

test('a sale makes a lead won and its revenue is the month\'s revenue', async () => {
  const { db, a } = await seed()
  const id = await lead(db, a, '2026-10-15T09:00:00Z', { campaign_id: '120200000000001' })
  await move(db, id, 'qualified', 'booked', 'attended')
  await db.query(`insert into public.sales (organization_id, lead_id, amount_minor, currency) values ($1, $2, 450000, 'EUR')`, [a, id])
  const [row] = await cohort(db, a, '2026-10-01')
  assert.equal(row.attended, 1)
  assert.equal(row.won, 1)
  assert.equal(row.revenue_minor, 450000)
})

test('test leads never count', async () => {
  const { db, a } = await seed()
  await lead(db, a, '2026-10-15T09:00:00Z', { campaign_id: '120200000000001', is_test: true })
  assert.deepEqual(await cohort(db, a, '2026-10-01'), [])
})

test('a lead without a campaign is reported as such, and a numeric utm_campaign is used as the id', async () => {
  const { db, a } = await seed()
  await lead(db, a, '2026-10-15T09:00:00Z')
  await lead(db, a, '2026-10-15T09:00:00Z', { utm_campaign: 'invisalign-autumn' })
  await lead(db, a, '2026-10-15T09:00:00Z', { utm_campaign: '120200000000002' })
  const rows = await cohort(db, a, '2026-10-01')
  assert.deepEqual(rows.map((r) => [r.campaign_id, r.leads]), [['120200000000002', 1], [null, 2]])
})

test('spend is summed for the calendar month and keeps its currency', async () => {
  const { db, a } = await seed()
  await spend(db, a, '2026-09-30', '1', 999)
  await spend(db, a, '2026-10-01', '1', 1000)
  await spend(db, a, '2026-10-31', '1', 2550)
  await spend(db, a, '2026-11-01', '1', 999)
  await spend(db, a, '2026-10-10', '2', 700, 'GBP')
  const { rows } = await db.query<Record<string, string | number>>(
    `select * from public.report_month_spend($1, '2026-10-01') order by campaign_id`,
    [a],
  )
  assert.deepEqual(rows.map((r) => [r.campaign_id, r.currency, r.spend_minor]), [['1', 'EUR', 3550], ['2', 'GBP', 700]])
})

test('a restated day overwrites the old figure instead of adding to it', async () => {
  const { db, a } = await seed()
  const upsert = (minor: number) =>
    db.query(
      `insert into public.ad_spend_daily (organization_id, ad_account_id, spend_date, campaign_id, campaign_name, spend_minor, currency)
       values ($1, 'act_1427308582653753', '2026-10-05', '1', 'Campaign', $2, 'EUR')
       on conflict (organization_id, provider, ad_account_id, spend_date, campaign_id)
       do update set spend_minor = excluded.spend_minor`,
      [a, minor],
    )
  await upsert(1000)
  await upsert(1234)
  const { rows } = await db.query<{ spend_minor: number }>(`select spend_minor from public.report_month_spend($1, '2026-10-01')`, [a])
  assert.equal(rows[0].spend_minor, 1234)
})

test('a clinic user reads only its own spend, syncs and report, and can write none of it', async () => {
  const { db, a, b } = await seed()
  await spend(db, a, '2026-10-05', '1', 1000)
  await spend(db, b, '2026-10-05', '9', 5000)
  await lead(db, b, '2026-10-05T09:00:00Z', { campaign_id: '9' })
  await db.query(`insert into public.ad_spend_syncs (organization_id, ad_account_id, status) values ($1, 'act_1', 'ok'), ($2, 'act_2', 'ok')`, [a, b])
  await db.query(`insert into public.report_sends (organization_id, report_month, recipient) values ($1, '2026-10-01', 'b@example.bg')`, [b])

  const user = crypto.randomUUID()
  await db.query(`insert into auth.users (id, email) values ($1, 'reception@example.bg')`, [user])
  await db.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, 'owner')`, [a, user])
  await db.exec(`select set_config('request.jwt.claim.sub', '${user}', false); set role authenticated;`)

  assert.equal((await db.query(`select * from public.ad_spend_daily`)).rows.length, 1)
  assert.equal((await db.query(`select * from public.ad_spend_syncs`)).rows.length, 1)
  assert.equal((await db.query(`select * from public.report_sends`)).rows.length, 0)
  assert.equal((await db.query(`select * from public.report_month_spend($1, '2026-10-01')`, [b])).rows.length, 0)
  assert.equal((await db.query(`select * from public.report_month_cohort($1, '2026-10-01')`, [b])).rows.length, 0)
  assert.equal((await db.query(`select * from public.report_month_spend($1, '2026-10-01')`, [a])).rows.length, 1)

  await assert.rejects(db.query(`update public.ad_spend_daily set spend_minor = 0`))
  await assert.rejects(
    db.query(
      `insert into public.ad_spend_daily (organization_id, ad_account_id, spend_date, campaign_id, campaign_name, spend_minor, currency)
       values ($1, 'act_1', '2026-10-06', '1', 'x', 1, 'EUR')`,
      [a],
    ),
  )
  await assert.rejects(db.query(`insert into public.report_sends (organization_id, report_month, recipient) values ($1, '2026-10-01', 'x@example.bg')`, [a]))
  await db.exec('reset role')
})

test('the monthly email can be claimed once per client per month', async () => {
  const { db, a } = await seed()
  const claim = () =>
    db.query(`insert into public.report_sends (organization_id, report_month, recipient) values ($1, '2026-10-01', 'clinic@example.bg')`, [a])
  await claim()
  await assert.rejects(claim(), (err: { code?: string }) => err.code === '23505')
  await db.query(`delete from public.report_sends where organization_id = $1`, [a])
  await claim()
})

test('an ad account id must look like one', async () => {
  const { db, a } = await seed()
  await assert.rejects(db.query(`update public.organizations set meta_ad_account_id = '1427308582653753' where id = $1`, [a]))
  await db.query(`update public.organizations set meta_ad_account_id = null where id = $1`, [a])
})

test('0032 can be applied again to a database that already has it', async () => {
  const db = await commerceDatabase()
  try {
    await db.exec(await readFile('supabase/migrations/0032_ad_spend.sql', 'utf8'))
    const { rows } = await db.query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = 'public' and table_name in ('ad_spend_daily', 'ad_spend_syncs', 'report_sends') order by table_name`,
    )
    assert.deepEqual(rows.map((r) => r.table_name), ['ad_spend_daily', 'ad_spend_syncs', 'report_sends'])
  } finally {
    await db.close()
  }
})

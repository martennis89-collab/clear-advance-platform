import assert from 'node:assert/strict'
import test from 'node:test'
import { commerceDatabase, databaseClient } from './commerce-test-db.mts'
import { loadConversionSignal, loadFunnelSummaries } from '../lib/funnel.ts'
import { LEADS_PAGE_SIZE, pageParam, pageWindow } from '../lib/pagination.ts'

type Db = Awaited<ReturnType<typeof commerceDatabase>>
const CLINIC_USER = '33333333-3333-4333-8333-333333333333'
const ADMIN_USER = '44444444-4444-4444-8444-444444444444'

async function rows(db: Db, sql: string, values: unknown[] = []) {
  return (await db.query<Record<string, any>>(sql, values)).rows
}

async function clinic(db: Db, slug: string, currency = 'EUR') {
  const [org] = await rows(
    db,
    `insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country)
     values ($1,$1,'dental',$2,'Europe/Sofia','lead_generation','bg','BG') returning id`,
    [slug, currency],
  )
  return org.id as string
}

/** n synthetic leads in one statement; the triggers run for each, as in production. */
async function leads(db: Db, org: string, n: number, opts: { status?: string; test?: boolean; tag?: string } = {}) {
  const tag = opts.tag ?? `${org.slice(0, 8)}-${opts.status ?? 'new'}-${opts.test ? 't' : 'r'}`
  const inserted = await rows(
    db,
    `insert into leads(organization_id,name,phone_e164,consent_privacy,consent_marketing,event_id,is_test)
     select $1,'Synthetic '||g,'+35988'||lpad(g::text,7,'0'),true,false,$2||'-'||g,$3
     from generate_series(1,$4::int) g returning id`,
    [org, tag, opts.test === true, n],
  )
  const ids = inserted.map((row) => row.id as string)
  if (opts.status && opts.status !== 'new') {
    await db.query(`update leads set status = $1 where id = any($2::uuid[])`, [opts.status, ids])
  }
  return ids
}

const sale = (db: Db, org: string, lead: string, amount: number, currency = 'EUR') =>
  rows(db, `insert into sales(organization_id,lead_id,amount_minor,currency) values ($1,$2,$3,$4) returning id`, [org, lead, amount, currency])

async function asUser(db: Db, user: string) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${user}',false);`)
}
async function asService(db: Db) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`)
}

test('1,500 leads are all counted, by stage, past the 1,000-row response cap', async () => {
  const db = await commerceDatabase()
  try {
    const org = await clinic(db, 'big-clinic')
    await leads(db, org, 700)
    await leads(db, org, 400, { status: 'contacted' })
    await leads(db, org, 250, { status: 'booked' })
    await leads(db, org, 100, { status: 'attended' })
    const won = await leads(db, org, 50, { status: 'won' })
    for (const id of won.slice(0, 40)) await sale(db, org, id, 25000)

    const summary = (await loadFunnelSummaries(databaseClient(db), org))!.get(org)!
    assert.equal(summary.leads, 1500)
    assert.deepEqual(summary.byStatus, { new: 700, contacted: 400, qualified: 0, booked: 250, attended: 100, won: 50, lost: 0 })
    assert.equal(summary.bookedOrLater, 400)
    assert.equal(summary.sales, 40)
    assert.equal(summary.revenueMinor, 40 * 25000)
    assert.equal(summary.wonWithoutSale, 10)
  } finally {
    await db.close()
  }
})

test('test leads and their sales are kept out of every statistic', async () => {
  const db = await commerceDatabase()
  try {
    const org = await clinic(db, 'test-mode-clinic')
    const [real] = await leads(db, org, 1, { status: 'won' })
    const [fake] = await leads(db, org, 1, { status: 'won', test: true })
    await leads(db, org, 5, { test: true })
    await sale(db, org, real, 150000)
    await sale(db, org, fake, 9999900)

    const summary = (await loadFunnelSummaries(databaseClient(db), org))!.get(org)!
    assert.equal(summary.leads, 1)
    assert.equal(summary.testLeads, 6)
    assert.equal(summary.byStatus.won, 1)
    assert.equal(summary.byStatus.new, 0, 'the five test leads at new are not counted at new')
    assert.equal(summary.sales, 1)
    assert.equal(summary.revenueMinor, 150000)

    const signal = (await loadConversionSignal(databaseClient(db), org))!
    assert.equal(signal.get('lead_created')?.count, 1, "a test lead's events are not conversion signal")
    assert.equal(signal.get('sale')?.count, 1)
    assert.equal(signal.get('sale')?.valueMinor, 150000)
  } finally {
    await db.close()
  }
})

test('voided sales and sales in another currency are never summed into revenue', async () => {
  const db = await commerceDatabase()
  try {
    const org = await clinic(db, 'currency-clinic')
    const [lead] = await leads(db, org, 1, { status: 'won' })
    const [wrong] = await sale(db, org, lead, 4000000)
    await db.query(`update sales set void_reason = 'typed an extra zero' where id = $1`, [wrong.id])
    await sale(db, org, lead, 400000)
    await sale(db, org, lead, 50000, 'BGN')

    const summary = (await loadFunnelSummaries(databaseClient(db), org))!.get(org)!
    assert.equal(summary.sales, 1)
    assert.equal(summary.revenueMinor, 400000)
    assert.equal(summary.otherCurrencySales, 1)
    assert.equal(summary.wonWithoutSale, 0)
  } finally {
    await db.close()
  }
})

test('zero is a known zero; an organisation with nothing yet still has a row', async () => {
  const db = await commerceDatabase()
  try {
    const org = await clinic(db, 'empty-clinic')
    const summary = (await loadFunnelSummaries(databaseClient(db), org))!.get(org)!
    assert.equal(summary.leads, 0)
    assert.equal(summary.sales, 0, 'no sales: the page shows "No sales recorded", not €0.00')
    assert.equal(summary.revenueMinor, 0)
  } finally {
    await db.close()
  }
})

test('unavailable is null, never zeros', async () => {
  const failing = {
    rpc: async () => ({ data: null, error: { code: 'PGRST000', message: 'connection refused' } }),
  } as any
  assert.equal(await loadFunnelSummaries(failing, 'x'), null)
  assert.equal(await loadConversionSignal(failing, 'x'), null)
})

test('a clinic login sees only its own numbers; a platform admin sees totals that reconcile', async () => {
  const db = await commerceDatabase()
  try {
    const mine = await clinic(db, 'my-clinic')
    const theirs = await clinic(db, 'their-clinic')
    const [myWon] = await leads(db, mine, 3, { status: 'won' })
    await leads(db, mine, 4)
    const [theirWon] = await leads(db, theirs, 2, { status: 'won' })
    await leads(db, theirs, 9, { status: 'booked' })
    await sale(db, mine, myWon, 100000)
    await sale(db, theirs, theirWon, 700000)

    await db.exec(`insert into auth.users(id,email) values
        ('${CLINIC_USER}','clinic@example.test'),('${ADMIN_USER}','admin@example.test');
      insert into organization_members(organization_id,user_id,role) values ('${mine}','${CLINIC_USER}','viewer');
      update profiles set is_platform_admin = true where id = '${ADMIN_USER}';`)

    // The clinic: asking for everything returns only its own organisation, and
    // asking for another clinic by id returns nothing at all.
    await asUser(db, CLINIC_USER)
    const visible = (await loadFunnelSummaries(databaseClient(db)))!
    assert.deepEqual([...visible.keys()], [mine])
    assert.equal(visible.get(mine)!.leads, 7)
    assert.equal((await loadFunnelSummaries(databaseClient(db), theirs))!.size, 0)
    assert.equal((await loadConversionSignal(databaseClient(db), theirs))!.size, 0)

    // The admin: every organisation, and each row equals what that client's own
    // overview computes.
    await asUser(db, ADMIN_USER)
    const all = (await loadFunnelSummaries(databaseClient(db)))!
    assert.deepEqual(new Set(all.keys()), new Set([mine, theirs]))
    for (const org of [mine, theirs]) {
      assert.deepEqual(all.get(org), (await loadFunnelSummaries(databaseClient(db), org))!.get(org))
    }

    // And the platform totals reconcile with the raw rows counted directly.
    await asService(db)
    const [raw] = await rows(
      db,
      `select (select count(*) from leads where not is_test)::int as leads,
              (select count(*) from leads where not is_test and status in ('booked','attended','won'))::int as booked,
              (select coalesce(sum(amount_minor),0) from sales where voided_at is null)::int as revenue`,
    )
    const sum = (pick: (s: any) => number) => [...all.values()].reduce((total, s) => total + pick(s), 0)
    assert.equal(sum((s) => s.leads), raw.leads)
    assert.equal(sum((s) => s.bookedOrLater), raw.booked)
    assert.equal(sum((s) => s.revenueMinor), raw.revenue)
  } finally {
    await db.close()
  }
})

test('anonymous callers cannot run the summary functions', async () => {
  const db = await commerceDatabase()
  try {
    await clinic(db, 'anon-clinic')
    await db.exec(`set role anon;`)
    await assert.rejects(db.query(`select * from funnel_summary(null)`), /permission denied/)
    await assert.rejects(db.query(`select * from conversion_signal_summary(gen_random_uuid())`), /permission denied/)
  } finally {
    await db.close()
  }
})

test('lead list pages reach every lead and clamp stale page links', () => {
  assert.equal(LEADS_PAGE_SIZE, 50)
  assert.deepEqual(pageWindow(1, 1500), { page: 1, pageCount: 30, from: 0, to: 49, total: 1500 })
  assert.deepEqual(pageWindow(30, 1500), { page: 30, pageCount: 30, from: 1450, to: 1499, total: 1500 })
  assert.equal(pageWindow(99, 1500).page, 30, 'past the end shows the last page')
  assert.deepEqual(pageWindow(3, 0), { page: 1, pageCount: 1, from: 0, to: 49, total: 0 })
  assert.equal(pageParam('7'), 7)
  for (const bad of [undefined, '', '0x2', '-1', '1e3', "1;drop", '9999999']) {
    assert.equal(pageParam(bad), 1, String(bad))
  }
  assert.equal(pageParam(['4', '5']), 4)
})

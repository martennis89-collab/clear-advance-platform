import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { commerceDatabase, databaseClient } from './commerce-test-db.mts'
import { encryptSecret } from '../lib/crypto.ts'
import { dispatchDueEvents } from '../lib/delivery/dispatch.ts'
import { loadDeliveryHealth } from '../lib/delivery/health.ts'

type Db = Awaited<ReturnType<typeof commerceDatabase>>
const MEMBER = '55555555-5555-4555-8555-555555555555'

async function rows(db: Db, sql: string, values: unknown[] = []) {
  return (await db.query<Record<string, any>>(sql, values)).rows
}

async function clinic(db: Db, slug: string, withMeta = true) {
  const [org] = await rows(
    db,
    `insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country)
     values ($1,$1,'dental','EUR','Europe/Sofia','lead_generation','bg','BG') returning id`,
    [slug],
  )
  if (withMeta) {
    await rows(
      db,
      `insert into integrations(organization_id,provider,meta_pixel_id,meta_capi_token_encrypted,enabled,test_mode,meta_test_event_code,approved_events)
       values ($1,'meta_capi','123456',$2,true,true,'TEST1','{lead_created,lead_qualified,appointment_booked,appointment_attended,sale}')`,
      [org.id, encryptSecret('test-token')],
    )
  }
  return org.id as string
}

/** n consenting synthetic leads; each queues one lead_created delivery. */
async function leads(db: Db, org: string, n: number) {
  await db.query(
    `insert into leads(organization_id,name,phone_e164,consent_privacy,consent_marketing,event_id)
     select $1,'Synthetic '||g,'+35988'||lpad(g::text,7,'0'),true,true,$2||'-'||g
     from generate_series(1,$3::int) g`,
    [org, org.slice(0, 8), n],
  )
}

async function fakeMeta() {
  const received: any[] = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      received.push(JSON.parse(raw))
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"events_received":1}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  process.env.META_GRAPH_BASE = `http://127.0.0.1:${(server.address() as any).port}`
  process.env.CREDENTIAL_ENCRYPTION_KEY = 'c'.repeat(64)
  return {
    received,
    close: () => {
      server.close()
      delete process.env.META_GRAPH_BASE
    },
  }
}

const statusCounts = (db: Db, org: string) =>
  rows(db, `select status::text, count(*)::int as n from event_deliveries where organization_id = $1 group by 1 order by 1`, [org])

test('one run drains the whole batch, not just the first claim of 5', async () => {
  const meta = await fakeMeta()
  const db = await commerceDatabase()
  try {
    const org = await clinic(db, 'queue-clinic')
    await leads(db, org, 12)

    const result = await dispatchDueEvents(50, databaseClient(db))
    assert.equal(result.considered, 12)
    assert.equal(result.delivered, 12)
    assert.equal(meta.received.length, 12)
    assert.equal(new Set(meta.received.map((body) => body.data[0].event_id)).size, 12, 'each event sent once')
    assert.deepEqual(await statusCounts(db, org), [{ status: 'delivered', n: 12 }])

    // Nothing left: a second run sends nothing more.
    assert.equal((await dispatchDueEvents(50, databaseClient(db))).considered, 0)
    assert.equal(meta.received.length, 12)
  } finally {
    meta.close()
    await db.close()
  }
})

test('the batch size and the time budget both bound a run, and nothing is lost', async () => {
  const meta = await fakeMeta()
  const db = await commerceDatabase()
  try {
    const org = await clinic(db, 'bounded-clinic')
    await leads(db, org, 12)

    const capped = await dispatchDueEvents(7, databaseClient(db))
    assert.equal(capped.delivered, 7)

    // Out of time before the first send: nothing sent, nothing marked failed.
    const outOfTime = await dispatchDueEvents(50, databaseClient(db), 0)
    assert.equal(outOfTime.considered, 0)
    assert.deepEqual(await statusCounts(db, org), [{ status: 'delivered', n: 7 }, { status: 'pending', n: 5 }])
    const [{ attempts }] = await rows(db, `select max(attempts)::int as attempts from event_deliveries where status = 'pending'`)
    assert.equal(attempts, 0, 'an unsent delivery has not used an attempt')

    await dispatchDueEvents(50, databaseClient(db))
    assert.deepEqual(await statusCounts(db, org), [{ status: 'delivered', n: 12 }])
    assert.equal(meta.received.length, 12)
  } finally {
    meta.close()
    await db.close()
  }
})

test('a delivery whose lead is gone fails permanently instead of retrying for ever', async () => {
  const meta = await fakeMeta()
  const db = await commerceDatabase()
  try {
    const org = await clinic(db, 'missing-lead-clinic')
    await leads(db, org, 1)
    const real = databaseClient(db)
    // The lead disappears between queueing and sending (an erasure racing the
    // dispatcher): the dispatcher's lookup finds nothing.
    const missing: any = { select: () => missing, eq: () => missing, maybeSingle: () => missing, then: (ok: any) => ok({ data: null, error: null }) }
    const client = new Proxy(real, { get: (target: any, key) => key === 'from' ? (table: string) => table === 'leads' ? missing : target.from(table) : target[key] })

    const result = await dispatchDueEvents(10, client)
    assert.equal(result.failed, 1)
    const [delivery] = await rows(db, `select status::text, permanent_failure, attempts, last_error from event_deliveries`)
    assert.deepEqual(delivery, { status: 'failed', permanent_failure: true, attempts: 1, last_error: 'lead missing' })

    // Even once its claim has lapsed it is never claimed again.
    await db.query(`update event_deliveries set next_attempt_at = now() - interval '1 hour'`)
    assert.equal((await dispatchDueEvents(10, client)).considered, 0)
    assert.equal(meta.received.length, 0)
  } finally {
    meta.close()
    await db.close()
  }
})

test('delivery health is counted in SQL past 1,000 rows, with stalled and latest errors', async () => {
  const db = await commerceDatabase()
  try {
    const org = await clinic(db, 'busy-clinic')
    await leads(db, org, 1200)
    const ids = (await rows(db, `select id from event_deliveries where organization_id = $1 order by created_at, id`, [org])).map((r) => r.id)
    const set = (from: number, to: number, patch: string) =>
      db.query(`update event_deliveries set ${patch} where id = any($1::uuid[])`, [ids.slice(from, to)])

    await set(0, 1000, `status = 'delivered', delivered_at = now() - interval '1 hour'`)
    await set(1000, 1001, `status = 'delivered', delivered_at = now()`)
    await set(1001, 1050, `status = 'skipped_no_consent'`)
    await set(1050, 1060, `status = 'failed', permanent_failure = true, last_error = 'older permanent', updated_at = now() - interval '1 day'`)
    await set(1060, 1061, `status = 'failed', permanent_failure = true, last_error = 'Older than the seven days Meta accepts', updated_at = now()`)
    await set(1061, 1070, `status = 'failed', last_error = 'older retryable', updated_at = now() - interval '1 day', next_attempt_at = now() + interval '1 hour'`)
    await set(1070, 1071, `status = 'failed', last_error = 'Meta rejected event (HTTP 503)', updated_at = now(), next_attempt_at = now() + interval '1 hour'`)
    // 129 still pending; 29 of them are well past due: the queue is not draining.
    await set(1071, 1100, `next_attempt_at = now() - interval '1 hour'`)
    await set(1100, 1200, `next_attempt_at = now() + interval '1 minute'`)

    const health = (await loadDeliveryHealth(databaseClient(db), org))!.get(org)!
    assert.equal(health.delivered, 1001)
    assert.equal(health.pending, 129)
    assert.equal(health.failed, 10)
    assert.equal(health.unsendable, 11)
    assert.equal(health.skipped, 49)
    assert.equal(health.stalled, 29)
    assert.equal(health.lastError, 'Meta rejected event (HTTP 503)', 'the most recent retryable error')
    assert.equal(health.lastUnsendableError, 'Older than the seven days Meta accepts')
    assert.ok(health.lastDeliveredAt && Date.now() - Date.parse(health.lastDeliveredAt) < 60_000)
    assert.ok(health.oldestWaitingAt)
  } finally {
    await db.close()
  }
})

test('a clinic member sees only its own delivery health; a failure to load is null, not healthy', async () => {
  const db = await commerceDatabase()
  try {
    const mine = await clinic(db, 'mine-deliveries')
    const theirs = await clinic(db, 'their-deliveries')
    await leads(db, mine, 2)
    await leads(db, theirs, 3)
    await db.exec(`insert into auth.users(id,email) values ('${MEMBER}','member@example.test');
      insert into organization_members(organization_id,user_id,role) values ('${mine}','${MEMBER}','viewer');
      set role authenticated; select set_config('request.jwt.claim.sub','${MEMBER}',false);`)

    const visible = (await loadDeliveryHealth(databaseClient(db)))!
    assert.deepEqual([...visible.keys()], [mine])
    assert.equal(visible.get(mine)!.pending, 2)
    assert.equal((await loadDeliveryHealth(databaseClient(db), theirs))!.size, 0)

    await db.exec(`reset role; set role anon;`)
    await assert.rejects(db.query(`select * from delivery_health_summary(null)`), /permission denied/)

    const failing = { rpc: async () => ({ data: null, error: { message: 'timeout' } }) } as any
    assert.equal(await loadDeliveryHealth(failing), null)
  } finally {
    await db.close()
  }
})

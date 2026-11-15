import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { commerceDatabase, databaseClient } from './commerce-test-db.mts'
import { encryptSecret } from '../lib/crypto.ts'
import { dispatchDueEvents } from '../lib/delivery/dispatch.ts'

type Db = Awaited<ReturnType<typeof commerceDatabase>>

async function rows(db: Db, sql: string, values: unknown[] = []) {
  return (await db.query<Record<string, any>>(sql, values)).rows
}

async function clinic(db: Db, slug: string) {
  const [org] = await rows(
    db,
    `insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country)
     values ($1,$1,'dental','EUR','Europe/Sofia','lead_generation','bg','BG') returning id`,
    [slug],
  )
  return org.id as string
}

async function lead(db: Db, org: string, name: string, phone = '+359888112233') {
  const [row] = await rows(
    db,
    `insert into leads(organization_id,name,phone_e164,email,consent_privacy,consent_marketing,event_id)
     values ($1,$2,$3,$4,true,true,$5) returning id`,
    [org, name, phone, `${name}@example.test`, `evt-${name}`],
  )
  return row.id as string
}

const move = (db: Db, id: string, status: string) =>
  db.query(`update leads set status = $1 where id = $2`, [status, id])

const events = (db: Db, id: string, name: string) =>
  rows(db, `select event_id from tracking_events where lead_id = $1 and event_name = $2`, [id, name])

test('moving a lead back and forth records every move but converts once per stage', async () => {
  const db = await commerceDatabase()
  try {
    const org = await clinic(db, 'back-and-forth')
    const id = await lead(db, org, 'patient')

    for (const status of ['contacted', 'qualified', 'booked', 'contacted', 'booked', 'attended', 'contacted', 'qualified', 'booked', 'attended']) {
      await move(db, id, status)
    }

    // The activity log keeps every move, including the corrections.
    const history = await rows(db, `select to_status from lead_status_history where lead_id = $1 order by created_at, id`, [id])
    assert.equal(history.length, 11, 'creation plus ten moves')

    // The conversion stream has one of each.
    for (const name of ['lead_qualified', 'appointment_booked', 'appointment_attended']) {
      const found = await events(db, id, name)
      assert.equal(found.length, 1, `${name} emitted more than once`)
      assert.equal(found[0].event_id, `${id}:${name}`, 'stable, deterministic event id')
    }
    assert.equal((await events(db, id, 'lead_created')).length, 1)
  } finally {
    await db.close()
  }
})

test('a lead whose first booking predates the fix is not booked again', async () => {
  const db = await commerceDatabase()
  try {
    const org = await clinic(db, 'legacy')
    const id = await lead(db, org, 'legacy')
    // What 0007 recorded before this migration: a booking under a random id.
    await rows(
      db,
      `insert into tracking_events(organization_id,lead_id,event_name,occurred_at,event_id)
       values ($1,$2,'appointment_booked',now(),gen_random_uuid()::text)`,
      [org, id],
    )
    await move(db, id, 'booked')
    await move(db, id, 'contacted')
    await move(db, id, 'booked')
    assert.equal((await events(db, id, 'appointment_booked')).length, 1)
  } finally {
    await db.close()
  }
})

test('legitimate independent facts are still represented', async () => {
  const db = await commerceDatabase()
  try {
    const org = await clinic(db, 'independent')
    const first = await lead(db, org, 'first')

    // A second appointment on a lead already Booked never changed its stage and
    // still emits nothing new: unchanged behaviour.
    await rows(db, `insert into appointments(organization_id,lead_id,scheduled_at) values ($1,$2,now() + interval '1 day')`, [org, first])
    await rows(db, `insert into appointments(organization_id,lead_id,scheduled_at) values ($1,$2,now() + interval '9 days')`, [org, first])
    assert.equal((await events(db, first, 'appointment_booked')).length, 1)

    // Two treatments paid separately are two purchases.
    for (const amount of [150000, 90000]) {
      await rows(db, `insert into sales(organization_id,lead_id,amount_minor,currency) values ($1,$2,$3,'EUR')`, [org, first, amount])
    }
    assert.equal((await events(db, first, 'sale')).length, 2)

    // A returning patient with a new enquiry is a new lead and converts on its own.
    const again = await lead(db, org, 'again')
    await move(db, again, 'booked')
    assert.equal((await events(db, again, 'appointment_booked')).length, 1)

    // Another clinic is untouched by this lead's history.
    const other = await clinic(db, 'other-clinic')
    const theirs = await lead(db, other, 'theirs')
    await move(db, theirs, 'booked')
    assert.equal((await events(db, theirs, 'appointment_booked')).length, 1)
  } finally {
    await db.close()
  }
})

test('a booking that failed to send retries once, under the same id, and is never sent twice', async () => {
  const db = await commerceDatabase()
  process.env.CREDENTIAL_ENCRYPTION_KEY = 'b'.repeat(64)
  const received: any[] = []
  let status = 503
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      received.push(JSON.parse(raw))
      res
        .writeHead(status, { 'Content-Type': 'application/json' })
        .end(status === 200 ? '{"events_received":1}' : '{"error":{"code":2,"message":"temporary"}}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  process.env.META_GRAPH_BASE = `http://127.0.0.1:${(server.address() as any).port}`
  const client = databaseClient(db)
  const sent = (name: string) => received.filter((body) => body.data[0].event_name === name)
  try {
    const org = await clinic(db, 'retry')
    await rows(
      db,
      `insert into integrations(organization_id,provider,meta_pixel_id,meta_capi_token_encrypted,enabled,test_mode,meta_test_event_code,approved_events)
       values ($1,'meta_capi','123456',$2,true,true,'TEST1','{lead_created,lead_qualified,appointment_booked,appointment_attended,sale}')`,
      [org, encryptSecret('test-token')],
    )
    const id = await lead(db, org, 'retrying')
    await move(db, id, 'booked')

    await dispatchDueEvents(10, client)
    assert.equal(sent('Schedule').length, 1)
    const [failed] = await rows(
      db,
      `select d.* from event_deliveries d join tracking_events e on e.id = d.tracking_event_id
       where e.event_name = 'appointment_booked'`,
    )
    assert.equal(failed.status, 'failed')
    assert.equal(failed.permanent_failure, false)

    // Re-entering the stage while the first send is still failing adds nothing.
    await move(db, id, 'contacted')
    await move(db, id, 'booked')
    assert.equal((await rows(db, `select id from event_deliveries`)).length, 2, 'lead_created + one booking')

    status = 200
    await rows(db, `update event_deliveries set next_attempt_at = now() where id = $1`, [failed.id])
    await dispatchDueEvents(10, client)
    assert.equal(sent('Schedule').length, 2)
    assert.equal(sent('Schedule')[1].data[0].event_id, `${id}:appointment_booked`)
    assert.equal(sent('Schedule')[0].data[0].event_id, sent('Schedule')[1].data[0].event_id)

    // Delivered: further dispatch runs send nothing more.
    await dispatchDueEvents(10, client)
    await dispatchDueEvents(10, client)
    assert.equal(sent('Schedule').length, 2)
    const [delivered] = await rows(db, `select status from event_deliveries where id = $1`, [failed.id])
    assert.equal(delivered.status, 'delivered')
  } finally {
    server.close()
    delete process.env.META_GRAPH_BASE
    await db.close()
  }
})

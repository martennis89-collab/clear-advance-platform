import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { commerceDatabase, databaseClient } from './commerce-test-db.mts'
import { encryptSecret } from '../lib/crypto.ts'
import { dispatchDueEvents } from '../lib/delivery/dispatch.ts'
import { APPROVABLE_EVENTS, eventPolicy, parseApprovedEvents } from '../lib/delivery/event-policy.ts'

/**
 * Migration 0048 and lib/delivery/event-policy.ts: each client approves which events
 * leave the platform. New integrations fail closed, existing ones keep behaving as
 * they did until reviewed, internal CRM events are never affected, and the sale
 * amount only travels when 'sale' is approved.
 */

type Db = Awaited<ReturnType<typeof commerceDatabase>>
const ADMIN = '71111111-1111-4111-8111-111111111111'

async function rows(db: Db, sql: string, values: unknown[] = []) {
  return (await db.query<Record<string, any>>(sql, values)).rows
}

test('policy: null is legacy, [] sends nothing, a list sends only its members, undefined fails closed', () => {
  assert.deepEqual(eventPolicy(null, 'sale'), { send: true, basis: 'legacy_unreviewed' })
  assert.deepEqual(eventPolicy([], 'lead_created'), { send: false, basis: 'not_approved' })
  assert.deepEqual(eventPolicy(['lead_created'], 'lead_created'), { send: true, basis: 'approved' })
  assert.equal(eventPolicy(['lead_created'], 'sale').send, false)
  assert.equal(eventPolicy(undefined, 'lead_created').send, false, 'a query that forgets the column must not open the gate')
  assert.equal(eventPolicy([], 'anything_unknown').send, false)
})

test('policy: the form parser rejects unknown names and returns a stable order', () => {
  assert.deepEqual(parseApprovedEvents(['sale', 'lead_created', 'sale']), ['lead_created', 'sale'])
  assert.deepEqual(parseApprovedEvents([]), [])
  assert.throws(() => parseApprovedEvents(['lead_created', 'purchase']), /invalid_event/)
})

test('the approvable list is exactly the tracking_event_name enum', async () => {
  const db = await commerceDatabase()
  try {
    const labels = (await rows(db, `select unnest(enum_range(null::tracking_event_name))::text as n`)).map((r) => r.n)
    assert.deepEqual([...labels].sort(), [...APPROVABLE_EVENTS].sort())
  } finally {
    await db.close()
  }
})

async function organisation(db: Db, slug: string) {
  const [org] = await rows(
    db,
    `insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country)
     values ($1,$1,'dental','EUR','Europe/Sofia','lead_generation','bg','BG') returning id`,
    [slug],
  )
  const [lead] = await rows(
    db,
    `insert into leads(organization_id,name,phone_e164,email,consent_privacy,consent_marketing,event_id)
     values ($1,'Synthetic Patient','+359888112233','synthetic@example.test',true,true,$2) returning id`,
    [org.id, `evt-${slug}`],
  )
  return { org: org.id as string, lead: lead.id as string }
}

test('database: a new integration fails closed, a caller cannot create a legacy row, and approval is stamped by the database', async () => {
  const db = await commerceDatabase()
  try {
    const { org } = await organisation(db, 'policy-db')
    await db.exec(`insert into auth.users(id,email) values ('${ADMIN}','admin@example.test')`)
    const [created] = await rows(db, `insert into integrations(organization_id,provider,meta_pixel_id,meta_capi_token_encrypted,enabled,test_mode)
      values ('${org}','meta_capi','123456','x',true,true) returning id, approved_events, event_policy_approved_by, event_policy_approved_at`)
    assert.deepEqual(created.approved_events, [], 'default is nothing approved')
    assert.equal(created.event_policy_approved_by, null)

    // An explicit NULL on insert is turned into "nothing approved", never legacy.
    await db.exec(`delete from integrations where id = '${created.id}'`)
    const [explicitNull] = await rows(db, `insert into integrations(organization_id,provider,meta_pixel_id,meta_capi_token_encrypted,enabled,test_mode,approved_events)
      values ('${org}','meta_capi','123456','x',true,true,null) returning id, approved_events`)
    assert.deepEqual(explicitNull.approved_events, [])

    // Unknown event names are refused by the database.
    await assert.rejects(db.query(`update integrations set approved_events = '{purchase}' where id = '${explicitNull.id}'`), /integrations_approved_events_known/)

    // A forged approver is overwritten by the session user.
    await db.exec(`select set_config('request.jwt.claim.sub','${ADMIN}',false)`)
    const [approved] = await rows(db, `update integrations set approved_events = '{lead_created}', event_policy_approved_by = '${explicitNull.id.replace(/./, '0')}'
      where id = '${explicitNull.id}' returning event_policy_approved_by, event_policy_approved_at`)
    assert.equal(approved.event_policy_approved_by, ADMIN)
    assert.ok(approved.event_policy_approved_at)

    // Editing something else leaves the approval record alone; a reviewed row cannot go back to legacy.
    await db.exec(`select set_config('request.jwt.claim.sub','',false)`)
    const [after] = await rows(db, `update integrations set test_mode = false, event_policy_approved_by = null where id = '${explicitNull.id}' returning event_policy_approved_by`)
    assert.equal(after.event_policy_approved_by, ADMIN)
    await assert.rejects(db.query(`update integrations set approved_events = null where id = '${explicitNull.id}'`), /cannot be returned to the unreviewed state/)
  } finally {
    await db.close()
  }
})

type Receiver = { received: any[]; close: () => Promise<void> }

async function receiver(): Promise<Receiver> {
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
  return { received, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
}

/** Every one of the five events, as synthetic data, for one clinic. */
async function allFiveEvents(db: Db, org: string, lead: string) {
  for (const status of ['qualified', 'booked', 'attended']) {
    await db.query(`update leads set status = '${status}' where id = '${lead}'`)
  }
  await db.query(`insert into sales(organization_id,lead_id,amount_minor,currency) values ('${org}','${lead}',123400,'EUR')`)
}

async function withReceiver(run: (db: Db, receiver: Receiver) => Promise<void>) {
  const db = await commerceDatabase()
  process.env.CREDENTIAL_ENCRYPTION_KEY = 'c'.repeat(64)
  const r = await receiver()
  try {
    await run(db, r)
  } finally {
    await r.close()
    await db.close()
  }
}

const integration = (db: Db, org: string) =>
  rows(db, `insert into integrations(organization_id,provider,meta_pixel_id,meta_capi_token_encrypted,enabled,test_mode,meta_test_event_code)
    values ($1,'meta_capi','123456',$2,true,true,'TEST1') returning id`, [org, encryptSecret('test-token')])

const sentNames = (received: any[]) => received.map((body: any) => body.data[0].event_name).sort()

test('delivery: a legacy integration is unchanged', () =>
  withReceiver(async (db, { received }) => {
    const { org, lead } = await organisation(db, 'legacy-clinic')
    await integration(db, org)
    // What migration 0048 leaves behind for a pre-existing row.
    await db.exec(`alter table integrations disable trigger integrations_guard_event_policy;
      update integrations set approved_events = null; alter table integrations enable trigger integrations_guard_event_policy`)
    await allFiveEvents(db, org, lead)

    await dispatchDueEvents(50, databaseClient(db))
    assert.deepEqual(sentNames(received), ['AppointmentAttended', 'Lead', 'Purchase', 'QualifiedLead', 'Schedule'])
  }))

test('delivery: a new integration sends nothing, the CRM keeps every event, and nothing is replayed once approved', () =>
  withReceiver(async (db, { received }) => {
    const { org, lead } = await organisation(db, 'new-clinic')
    await integration(db, org) // default: nothing approved
    await allFiveEvents(db, org, lead)

    const result = await dispatchDueEvents(50, databaseClient(db))
    assert.equal(received.length, 0, 'nothing reached the destination')
    assert.equal(result.skipped, 5)
    assert.equal((await rows(db, `select count(*)::int n from tracking_events where organization_id = '${org}'`))[0].n, 5, 'every internal event is still recorded')
    assert.equal((await rows(db, `select count(*)::int n from sales where organization_id = '${org}'`))[0].n, 1, 'the sale and its amount stay in the CRM')
    assert.equal((await rows(db, `select count(*)::int n from event_deliveries where status = 'skipped_event_not_approved'`))[0].n, 5)

    // Approving later affects what happens next, not what was already skipped.
    await db.exec(`update integrations set approved_events = '{lead_created,sale}' where organization_id = '${org}'`)
    await dispatchDueEvents(50, databaseClient(db))
    assert.equal(received.length, 0, 'skipped events are not replayed')
  }))

test('delivery: only approved events leave, and the sale amount travels only with an approved sale', () =>
  withReceiver(async (db, { received }) => {
    const { org, lead } = await organisation(db, 'partial-clinic')
    await integration(db, org)
    await db.exec(`update integrations set approved_events = '{lead_created,appointment_booked}' where organization_id = '${org}'`)
    await allFiveEvents(db, org, lead)

    await dispatchDueEvents(50, databaseClient(db))
    assert.deepEqual(sentNames(received), ['Lead', 'Schedule'])
    const wire = JSON.stringify(received)
    assert.ok(!wire.includes('Purchase') && !wire.includes('1234') && !wire.includes('custom_data'), 'no sale amount in anything sent')
  }))

test('delivery: approving sale sends the Purchase with its amount', () =>
  withReceiver(async (db, { received }) => {
    const { org, lead } = await organisation(db, 'sale-clinic')
    await integration(db, org)
    await db.exec(`update integrations set approved_events = '{sale}' where organization_id = '${org}'`)
    await allFiveEvents(db, org, lead)

    await dispatchDueEvents(50, databaseClient(db))
    assert.deepEqual(sentNames(received), ['Purchase'])
    assert.equal(received[0].data[0].custom_data.value, 1234)
  }))

test('delivery: the allowlist is per client', () =>
  withReceiver(async (db, { received }) => {
    const a = await organisation(db, 'client-a')
    const b = await organisation(db, 'client-b')
    await integration(db, a.org)
    await integration(db, b.org)
    await db.exec(`update integrations set approved_events = '{lead_created}' where organization_id = '${a.org}'`)
    await allFiveEvents(db, b.org, b.lead)

    await dispatchDueEvents(50, databaseClient(db))
    assert.deepEqual(sentNames(received), ['Lead'], "A's approval sends A's lead only; B approved nothing")
    assert.equal(received.filter((body: any) => JSON.stringify(body).includes('Purchase')).length, 0)
  }))

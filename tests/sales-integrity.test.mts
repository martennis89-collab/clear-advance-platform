import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { commerceDatabase, databaseClient } from './commerce-test-db.mts'
import { encryptSecret } from '../lib/crypto.ts'
import { dispatchDueEvents } from '../lib/delivery/dispatch.ts'
import { activeRevenueMinor, isWonWithoutSale, saleFormKey } from '../lib/sales.ts'

type Db = Awaited<ReturnType<typeof commerceDatabase>>
const OPERATOR = '22222222-2222-4222-8222-222222222222'

async function rows(db: Db, sql: string, values: unknown[] = []) {
  return (await db.query<Record<string, any>>(sql, values)).rows
}

async function clinicWithLead(db: Db, slug = 'sales-clinic') {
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

const sale = (org: string, lead: string, amount: number, source?: [string, string]) =>
  `insert into sales(organization_id,lead_id,amount_minor,currency${source ? ',source_system,source_event_id' : ''})
   values ('${org}','${lead}',${amount},'EUR'${source ? `,'${source[0]}','${source[1]}'` : ''}) returning id`

const saleEvents = (db: Db, lead: string) =>
  rows(db, `select id from tracking_events where lead_id = $1 and event_name = 'sale'`, [lead])

test('one form key or external operation id records one sale and one Purchase', async () => {
  const db = await commerceDatabase()
  try {
    const { org, lead } = await clinicWithLead(db)
    const key = '6f1d1c3a-2b4e-4c5d-9e8f-1a2b3c4d5e6f'

    // Double click / browser retry / resubmitted page: the same console key.
    await rows(db, sale(org, lead, 400000, ['console', key]))
    await assert.rejects(db.query(sale(org, lead, 400000, ['console', key])), (err: any) => err.code === '23505')

    // A clinic system retrying the same webhook.
    await rows(db, sale(org, lead, 90000, ['zubite', 'invoice-77']))
    await assert.rejects(db.query(sale(org, lead, 90000, ['zubite', 'invoice-77'])), (err: any) => err.code === '23505')

    assert.equal((await rows(db, `select id from sales where lead_id = $1`, [lead])).length, 2)
    assert.equal((await saleEvents(db, lead)).length, 2)

    // The same key in another clinic is that clinic's own sale.
    const other = await clinicWithLead(db, 'other-sales-clinic')
    await rows(db, sale(other.org, other.lead, 400000, ['console', key]))
    assert.equal((await saleEvents(db, other.lead)).length, 1)
  } finally {
    await db.close()
  }
})

test('a sale can only be voided, once, with a reason, by the caller recorded as voider', async () => {
  const db = await commerceDatabase()
  try {
    const { org, lead } = await clinicWithLead(db)
    const [{ id }] = await rows(db, sale(org, lead, 4000000))

    await db.exec(`insert into auth.users(id,email) values ('${OPERATOR}','operator@example.test');
      insert into organization_members(organization_id,user_id,role) values ('${org}','${OPERATOR}','admin');
      set role authenticated; select set_config('request.jwt.claim.sub','${OPERATOR}',false);`)

    // Editing the fact is refused, whichever field. (The caller is an admin: since 0038
    // only owners and admins can void, which tests/sales-void-roles.test.mts covers.)
    for (const change of [`amount_minor = 400000`, `currency = 'BGN'`, `occurred_at = now() - interval '1 day'`, `note = 'changed'`]) {
      await assert.rejects(db.query(`update sales set ${change} where id = '${id}'`), /cannot be edited/, change)
    }
    // Voiding without a reason violates the pair constraint.
    await assert.rejects(db.query(`update sales set voided_at = now() where id = '${id}'`), /sales_void_reason_pair/)

    await db.query(`update sales set void_reason = 'amount mistyped: 400 not 40000' where id = '${id}'`)
    await db.exec(`reset role`)
    const [voided] = await rows(db, `select voided_at, voided_by, void_reason, amount_minor from sales where id = $1`, [id])
    assert.ok(voided.voided_at, 'voided_at is set by the database')
    assert.equal(voided.voided_by, OPERATOR, 'who voided it is recorded from the session, not the caller')
    assert.equal(Number(voided.amount_minor), 4000000, 'the original amount is kept')

    // Once voided, nothing more: not un-voided, not voided again.
    await assert.rejects(db.query(`update sales set void_reason = null, voided_at = null where id = '${id}'`), /already voided/)
    await assert.rejects(db.query(`update sales set void_reason = 'again, differently' where id = '${id}'`), /already voided/)
  } finally {
    await db.close()
  }
})

test('a clinic user cannot delete a sale; the erasure path still can', async () => {
  const db = await commerceDatabase()
  try {
    const { org, lead } = await clinicWithLead(db)
    const [{ id }] = await rows(db, sale(org, lead, 120000))
    await db.exec(`insert into auth.users(id,email) values ('${OPERATOR}','operator@example.test');
      insert into organization_members(organization_id,user_id,role) values ('${org}','${OPERATOR}','owner');
      set role authenticated; select set_config('request.jwt.claim.sub','${OPERATOR}',false);`)
    await assert.rejects(db.query(`delete from sales where id = '${id}'`), /permission denied/)
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`)
    assert.equal((await rows(db, `select id from sales where id = $1`, [id])).length, 1)

    assert.equal((await rows(db, `select erase_lead('${lead}','${org}') as n`))[0].n, 1)
    assert.equal((await rows(db, `select id from sales where id = $1`, [id])).length, 0)
  } finally {
    await db.close()
  }
})

test('revenue counts only active sales; Won with no active sale is missing revenue', () => {
  const active = { amount_minor: 150000, voided_at: null }
  const voided = { amount_minor: 4000000, voided_at: '2026-11-15T10:00:00Z' }
  assert.equal(activeRevenueMinor([active, voided]), 150000)
  assert.equal(activeRevenueMinor([voided]), 0)
  assert.equal(isWonWithoutSale('won', []), true)
  assert.equal(isWonWithoutSale('won', [voided]), true, 'a voided sale is not a recorded sale')
  assert.equal(isWonWithoutSale('won', [active]), false)
  assert.equal(isWonWithoutSale('booked', []), false)
})

test('only a UUID is accepted as a form key', () => {
  assert.equal(saleFormKey('6F1D1C3A-2B4E-4C5D-9E8F-1A2B3C4D5E6F'), '6f1d1c3a-2b4e-4c5d-9e8f-1a2b3c4d5e6f')
  for (const bad of [null, '', 'anything', "x'; drop table sales; --", '6f1d1c3a2b4e4c5d9e8f1a2b3c4d5e6f']) {
    assert.equal(saleFormKey(bad), null, String(bad))
  }
})

test('a sale voided before delivery never reaches Meta; an active one does', async () => {
  const db = await commerceDatabase()
  process.env.CREDENTIAL_ENCRYPTION_KEY = 'b'.repeat(64)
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
  try {
    const { org, lead } = await clinicWithLead(db)
    await rows(
      db,
      `insert into integrations(organization_id,provider,meta_pixel_id,meta_capi_token_encrypted,enabled,test_mode,meta_test_event_code,approved_events)
       values ($1,'meta_capi','123456',$2,true,true,'TEST1','{lead_created,lead_qualified,appointment_booked,appointment_attended,sale}')`,
      [org, encryptSecret('test-token')],
    )
    const [wrong] = await rows(db, sale(org, lead, 4000000))
    await rows(db, `update sales set void_reason = 'typed an extra zero' where id = $1`, [wrong.id])
    const [right] = await rows(db, sale(org, lead, 400000))

    await dispatchDueEvents(10, databaseClient(db))
    const purchases = received.filter((body) => body.data[0].event_name === 'Purchase')
    assert.equal(purchases.length, 1)
    assert.equal(purchases[0].data[0].custom_data.value, 4000)

    const [skipped] = await rows(
      db,
      `select d.status, d.permanent_failure, d.last_error from event_deliveries d
       join tracking_events e on e.id = d.tracking_event_id where e.source_id = $1`,
      [wrong.id],
    )
    assert.equal(skipped.status, 'failed')
    assert.equal(skipped.permanent_failure, true)
    assert.match(skipped.last_error, /voided/)
    assert.ok(right.id)
  } finally {
    server.close()
    delete process.env.META_GRAPH_BASE
    await db.close()
  }
})

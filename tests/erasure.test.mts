import assert from 'node:assert/strict'
import test from 'node:test'
import { commerceDatabase } from './commerce-test-db.mts'

const HASH = 'a'.repeat(64)

const ORG = (slug: string, kind: 'lead_generation' | 'ecommerce' = 'lead_generation') =>
  `insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country)
   values ('${slug}','${slug}','dental','EUR','Europe/Sofia','${kind}','bg','BG') returning id`

const LEAD = (org: string, name: string, isTest: boolean) =>
  `insert into leads(organization_id,name,phone_e164,email,consent_privacy,consent_marketing,event_id,is_test)
   values ('${org}','${name}','+359888112233','${name}@example.bg',true,true,'evt-${name}',${isTest}) returning id`

test('purging test data removes it entirely and cannot touch anything real', async () => {
  const db = await commerceDatabase()
  try {
    const query = async (sql: string) => (await db.query<Record<string, any>>(sql)).rows
    const [org] = await query(ORG('purge-me'))
    const [testLead] = await query(LEAD(org.id, 'testlead', true))
    const [realLead] = await query(LEAD(org.id, 'reallead', false))

    // Give both leads a derived trail: a sale produces a conversion event, which
    // the trigger queues for delivery.
    for (const lead of [testLead, realLead]) {
      await query(`insert into sales(organization_id,lead_id,amount_minor,currency)
                   values ('${org.id}','${lead.id}',400000,'EUR')`)
    }
    const before = await query(`select id from tracking_events where organization_id='${org.id}'`)
    assert.ok(before.length >= 4)

    const [counts] = await query(`select * from purge_test_data('${org.id}')`)
    assert.equal(counts.leads_deleted, 1)

    // The test lead is gone, and so is everything derived from it.
    assert.equal((await query(`select id from leads where id='${testLead.id}'`)).length, 0)
    assert.equal((await query(`select id from sales where lead_id='${testLead.id}'`)).length, 0)
    assert.equal((await query(`select id from tracking_events where lead_id='${testLead.id}'`)).length, 0)
    assert.equal(
      (await query(`select id from lead_status_history where lead_id='${testLead.id}'`)).length,
      0,
    )

    // The real lead is untouched. This is the assertion that matters most.
    assert.equal((await query(`select id from leads where id='${realLead.id}'`)).length, 1)
    assert.ok((await query(`select id from tracking_events where lead_id='${realLead.id}'`)).length > 0)
  } finally {
    await db.close()
  }
})

test('a live payment survives a purge that removes the test ones', async () => {
  const db = await commerceDatabase()
  try {
    const query = async (sql: string) => (await db.query<Record<string, any>>(sql)).rows
    const [org] = await query(ORG('shop', 'ecommerce'))
    const [destination] = await query(
      `insert into integrations(organization_id,provider,meta_pixel_id,meta_capi_token_encrypted,enabled,test_mode)
       values ('${org.id}','meta_capi','123456','encrypted',true,true) returning id`,
    )

    const connection = async (live: boolean) =>
      (
        await query(
          `insert into commerce_connections(organization_id,integration_id,provider,name,signing_secret_encrypted,enabled,livemode,source_url,consent_notice_verified)
           values ('${org.id}','${destination.id}','stripe','${live ? 'Live' : 'Test'}','encrypted',true,${live},'https://shop.example',true) returning id`,
        )
      )[0]

    const testConnection = await connection(false)
    const liveConnection = await connection(true)

    const order = (conn: string, suffix: string, live: boolean) =>
      `insert into commerce_orders(organization_id,connection_id,provider_event_id,provider_order_id,amount_minor,currency,currency_exponent,occurred_at,consent_marketing,match_data,source_url,livemode)
       values ('${org.id}','${conn}','evt_${suffix}','pi_${suffix}',1299,'EUR',2,now(),true,'{"em":"${HASH}"}','https://shop.example',${live}) returning id`

    const [testOrder] = await query(order(testConnection.id, 'test', false))
    const [liveOrder] = await query(order(liveConnection.id, 'live', true))

    // Immutability still holds for everyone outside the erasure path.
    await assert.rejects(
      db.exec(`delete from commerce_orders where id='${testOrder.id}'`),
      /immutable/,
    )

    const [counts] = await query(`select * from purge_test_data('${org.id}')`)
    assert.equal(counts.orders_deleted, 1)
    assert.equal((await query(`select id from commerce_orders where id='${testOrder.id}'`)).length, 0)
    assert.equal(
      (await query(`select id from tracking_events where commerce_order_id='${testOrder.id}'`)).length,
      0,
    )

    // A real payment is untouched, and still cannot be deleted by hand.
    assert.equal((await query(`select id from commerce_orders where id='${liveOrder.id}'`)).length, 1)
    await assert.rejects(
      db.exec(`delete from commerce_orders where id='${liveOrder.id}'`),
      /immutable/,
    )
  } finally {
    await db.close()
  }
})

test('erasing one lead leaves no trace of them and cannot cross tenants', async () => {
  const db = await commerceDatabase()
  try {
    const query = async (sql: string) => (await db.query<Record<string, any>>(sql)).rows
    const [a] = await query(ORG('clinic-a'))
    const [b] = await query(ORG('clinic-b'))
    const [patient] = await query(LEAD(a.id, 'patient', false))
    const [other] = await query(LEAD(b.id, 'other', false))
    await query(`insert into sales(organization_id,lead_id,amount_minor,currency)
                 values ('${a.id}','${patient.id}',400000,'EUR')`)

    // A mistyped organisation cannot reach into another tenant's records.
    assert.equal((await query(`select erase_lead('${other.id}','${a.id}') as n`))[0].n, 0)
    assert.equal((await query(`select id from leads where id='${other.id}'`)).length, 1)

    assert.equal((await query(`select erase_lead('${patient.id}','${a.id}') as n`))[0].n, 1)
    for (const table of ['sales', 'tracking_events', 'lead_status_history']) {
      assert.equal(
        (await query(`select id from ${table} where lead_id='${patient.id}'`)).length,
        0,
        `${table} still holds a row for the erased lead`,
      )
    }
    assert.equal((await query(`select id from leads where id='${patient.id}'`)).length, 0)
    assert.equal((await query(`select id from event_deliveries where organization_id='${a.id}'`)).length, 0)
  } finally {
    await db.close()
  }
})

test('a signed-in user who is not a platform admin is refused', async () => {
  const db = await commerceDatabase()
  try {
    const query = async (sql: string) => (await db.query<Record<string, any>>(sql)).rows
    const [org] = await query(ORG('guarded'))
    await query(LEAD(org.id, 'testlead', true))

    const uid = '00000000-0000-0000-0000-000000000042'
    await db.exec(`insert into auth.users(id,email) values ('${uid}','operator@example.bg')`)
    await db.exec(`update profiles set is_platform_admin = false where id = '${uid}'`)
    await db.exec(`set request.jwt.claim.sub = '${uid}'`)

    await assert.rejects(db.exec(`select purge_test_data('${org.id}')`), /not authorised/)
    await assert.rejects(db.exec(`select erase_lead('${uid}','${org.id}')`), /not authorised/)

    await db.exec(`set request.jwt.claim.sub = ''`)
    assert.equal((await query(`select id from leads where organization_id='${org.id}'`)).length, 1)
  } finally {
    await db.close()
  }
})

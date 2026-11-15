import assert from 'node:assert/strict'
import test from 'node:test'
import { commerceDatabase } from './commerce-test-db.mts'

/**
 * Migration 0037. sales.created_by and sales.voided_by reference auth.users
 * ON DELETE SET NULL. That action is an UPDATE of the sales row, and the
 * immutability guard of 0033 must let it through, and nothing else.
 */

type Db = Awaited<ReturnType<typeof commerceDatabase>>

const OPERATOR = '22222222-2222-4222-8222-222222222222'
const OTHER_USER = '33333333-3333-4333-8333-333333333333'
const OUTSIDER = '44444444-4444-4444-8444-444444444444'

async function rows(db: Db, sql: string) {
  return (await db.query<Record<string, any>>(sql)).rows
}

async function clinic(db: Db, slug: string) {
  const [org] = await rows(
    db,
    `insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country)
     values ('${slug}','${slug}','dental','EUR','Europe/Sofia','lead_generation','bg','BG') returning id`,
  )
  const [lead] = await rows(
    db,
    `insert into leads(organization_id,name,phone_e164,email,consent_privacy,consent_marketing,event_id)
     values ('${org.id}','Synthetic Patient','+359888112233','synthetic-${slug}@example.test',true,true,'evt-${slug}') returning id`,
  )
  return { org: org.id as string, lead: lead.id as string }
}

const asUser = (id: string) =>
  `set role authenticated; select set_config('request.jwt.claim.sub','${id}',false);`
const asSuperuser = `reset role; select set_config('request.jwt.claim.sub','',false);`

async function setup(db: Db) {
  await db.exec(`insert into auth.users(id,email) values
    ('${OPERATOR}','operator@example.test'),('${OTHER_USER}','other@example.test'),('${OUTSIDER}','outsider@example.test')`)
  const a = await clinic(db, 'clinic-a')
  const b = await clinic(db, 'clinic-b')
  await db.exec(`insert into organization_members(organization_id,user_id,role) values
    ('${a.org}','${OPERATOR}','owner'),('${a.org}','${OTHER_USER}','owner'),('${b.org}','${OUTSIDER}','owner')`)
  return { a, b }
}

test('deleting a user clears who recorded and who voided a sale, and nothing else', async () => {
  const db = await commerceDatabase()
  try {
    const { a, b } = await setup(db)
    const [recorded] = await rows(db, `insert into sales(organization_id,lead_id,amount_minor,currency,created_by)
      values ('${a.org}','${a.lead}',100000,'EUR','${OPERATOR}') returning id`)
    const [kept] = await rows(db, `insert into sales(organization_id,lead_id,amount_minor,currency,created_by)
      values ('${a.org}','${a.lead}',55000,'EUR','${OTHER_USER}') returning id`)
    const [elsewhere] = await rows(db, `insert into sales(organization_id,lead_id,amount_minor,currency,created_by)
      values ('${b.org}','${b.lead}',70000,'EUR','${OUTSIDER}') returning id`)

    // OTHER_USER voids the sale OPERATOR recorded.
    await db.exec(`${asUser(OTHER_USER)}
      update sales set void_reason = 'synthetic correction' where id = '${recorded.id}';${asSuperuser}`)

    const before = {
      events: (await rows(db, `select count(*)::int n from tracking_events where event_name = 'sale'`))[0].n,
      sales: (await rows(db, `select id, organization_id, lead_id, amount_minor, currency, occurred_at, source_system, source_event_id, voided_at, void_reason, created_at from sales order by id`)),
    }

    await db.exec(`delete from auth.users where id = '${OPERATOR}'`)

    const [row] = await rows(db, `select created_by, voided_by, voided_at, void_reason, amount_minor from sales where id = '${recorded.id}'`)
    assert.equal(row.created_by, null, 'the deleted user is cleared')
    assert.equal(row.voided_by, OTHER_USER, 'a different voider is untouched')
    assert.ok(row.voided_at && row.void_reason, 'the void and its reason survive')
    assert.equal(Number(row.amount_minor), 100000)

    // Same user both recorded and voided: both columns clear, in two FK actions.
    await db.exec(`insert into auth.users(id,email) values ('55555555-5555-4555-8555-555555555555','both@example.test');
      insert into organization_members(organization_id,user_id,role) values ('${a.org}','55555555-5555-4555-8555-555555555555','owner')`)
    const [both] = await rows(db, `insert into sales(organization_id,lead_id,amount_minor,currency,created_by)
      values ('${a.org}','${a.lead}',9000,'EUR','55555555-5555-4555-8555-555555555555') returning id`)
    await db.exec(`${asUser('55555555-5555-4555-8555-555555555555')}
      update sales set void_reason = 'synthetic duplicate' where id = '${both.id}';${asSuperuser}
      delete from auth.users where id = '55555555-5555-4555-8555-555555555555'`)
    const [cleared] = await rows(db, `select created_by, voided_by, voided_at, void_reason from sales where id = '${both.id}'`)
    assert.deepEqual([cleared.created_by, cleared.voided_by], [null, null])
    assert.ok(cleared.voided_at && cleared.void_reason)

    // Sales history is intact: same rows, same values, same events. Only the user columns differ.
    const after = await rows(db, `select id, organization_id, lead_id, amount_minor, currency, occurred_at, source_system, source_event_id, voided_at, void_reason, created_at from sales where id <> '${both.id}' order by id`)
    assert.deepEqual(after, before.sales, 'no sale value, lead, organisation, date or void changed')
    assert.equal((await rows(db, `select count(*)::int n from tracking_events where event_name = 'sale'`))[0].n, before.events + 1, 'only the one sale added in this test added an event')

    // Other users' attribution and other organisations are untouched.
    assert.equal((await rows(db, `select created_by from sales where id = '${kept.id}'`))[0].created_by, OTHER_USER)
    assert.equal((await rows(db, `select created_by from sales where id = '${elsewhere.id}'`))[0].created_by, OUTSIDER)
  } finally {
    await db.close()
  }
})

test('tenant isolation holds after a user is deleted', async () => {
  const db = await commerceDatabase()
  try {
    const { a, b } = await setup(db)
    await db.exec(`insert into sales(organization_id,lead_id,amount_minor,currency,created_by)
      values ('${a.org}','${a.lead}',100000,'EUR','${OPERATOR}'),('${b.org}','${b.lead}',70000,'EUR','${OUTSIDER}')`)
    await db.exec(`delete from auth.users where id = '${OPERATOR}'`)

    await db.exec(asUser(OUTSIDER))
    assert.deepEqual((await rows(db, `select organization_id from sales`)).map((r) => r.organization_id), [b.org], 'clinic B sees only its own sale')
    await db.exec(asUser(OTHER_USER))
    assert.deepEqual((await rows(db, `select organization_id from sales`)).map((r) => r.organization_id), [a.org], 'clinic A sees only its own sale')
    await db.exec(asSuperuser)
  } finally {
    await db.close()
  }
})

test('the guard cannot be bypassed from a session, a function or the service role', async () => {
  const db = await commerceDatabase()
  try {
    const { a } = await setup(db)
    const [{ id }] = await rows(db, `insert into sales(organization_id,lead_id,amount_minor,currency,created_by)
      values ('${a.org}','${a.lead}',100000,'EUR','${OPERATOR}') returning id`)

    await db.exec(asUser(OPERATOR))
    const refuse = (sql: string, message = /cannot be edited/) => assert.rejects(db.query(sql), message, sql)

    await refuse(`update sales set created_by = null where id = '${id}'`)
    await refuse(`update sales set created_by = '${OTHER_USER}' where id = '${id}'`)
    await refuse(`update sales set amount_minor = 1 where id = '${id}'`)
    await refuse(`update sales set lead_id = lead_id, organization_id = '${OUTSIDER}' where id = '${id}'`, /./)
    // Wrapping the update in a function body does not raise the trigger depth.
    await refuse(`do $$ begin update sales set created_by = null where id = '${id}'; end $$`)
    await refuse(`do $$ begin update sales set created_by = null, voided_by = null where id = '${id}'; end $$`)

    // A forged voider is overwritten by the session's own id.
    await db.query(`update sales set void_reason = 'synthetic', voided_by = '${OTHER_USER}' where id = '${id}'`)
    await db.exec(asSuperuser)
    assert.equal((await rows(db, `select voided_by from sales where id = '${id}'`))[0].voided_by, OPERATOR)

    // Once voided, voided_by cannot be cleared by a direct statement either.
    await db.exec(asUser(OPERATOR))
    await refuse(`update sales set voided_by = null where id = '${id}'`, /cannot be edited|already voided/)
    await db.exec(asSuperuser)

    // The service role is bound by the same rule.
    await db.exec(`set role service_role`)
    await refuse(`update sales set created_by = null where id = '${id}'`)
    await db.exec(`reset role`)
  } finally {
    await db.close()
  }
})

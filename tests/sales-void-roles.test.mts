import assert from 'node:assert/strict'
import test from 'node:test'
import { canVoidSale } from '../lib/auth.ts'
import { commerceDatabase } from './commerce-test-db.mts'

/**
 * Migration 0038. Recording a sale stays open to every operator role; voiding one is
 * limited to platform admins and organisation owners/admins. The database refuses it,
 * not only the Server Action.
 */

type Db = Awaited<ReturnType<typeof commerceDatabase>>

const U = {
  owner: '61111111-1111-4111-8111-111111111111',
  admin: '62222222-2222-4222-8222-222222222222',
  member: '63333333-3333-4333-8333-333333333333',
  viewer: '64444444-4444-4444-8444-444444444444',
  outsider: '65555555-5555-4555-8555-555555555555',
  platform: '66666666-6666-4666-8666-666666666666',
}

async function rows(db: Db, sql: string) {
  return (await db.query<Record<string, any>>(sql)).rows
}
const asUser = (id: string) => `set role authenticated; select set_config('request.jwt.claim.sub','${id}',false);`
const asSuperuser = `reset role; select set_config('request.jwt.claim.sub','',false);`

async function setup(db: Db) {
  for (const [name, id] of Object.entries(U)) {
    await db.exec(`insert into auth.users(id,email) values ('${id}','${name}@example.test')`)
  }
  const [org] = await rows(db, `insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country)
    values ('void-a','void-a','dental','EUR','Europe/Sofia','lead_generation','bg','BG') returning id`)
  const [other] = await rows(db, `insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country)
    values ('void-b','void-b','dental','EUR','Europe/Sofia','lead_generation','bg','BG') returning id`)
  await db.exec(`insert into organization_members(organization_id,user_id,role) values
    ('${org.id}','${U.owner}','owner'),('${org.id}','${U.admin}','admin'),('${org.id}','${U.member}','member'),
    ('${org.id}','${U.viewer}','viewer'),('${other.id}','${U.outsider}','owner');
    update profiles set is_platform_admin = true where id = '${U.platform}'`)
  const [lead] = await rows(db, `insert into leads(organization_id,name,phone_e164,email,consent_privacy,consent_marketing,event_id)
    values ('${org.id}','Synthetic Patient','+359888112233','synthetic-void@example.test',true,true,'evt-void') returning id`)
  const sale = async (amount: number) =>
    (await rows(db, `insert into sales(organization_id,lead_id,amount_minor,currency,created_by)
      values ('${org.id}','${lead.id}',${amount},'EUR','${U.member}') returning id`))[0].id as string
  return { org: org.id as string, sale }
}

async function tryVoid(db: Db, user: string, id: string) {
  await db.exec(asUser(user))
  try {
    return (await rows(db, `update sales set void_reason = 'synthetic correction' where id = '${id}' returning voided_by`)).length
  } finally {
    await db.exec(asSuperuser)
  }
}

test('members can record a sale but only owners, admins and platform admins can void one', async () => {
  const db = await commerceDatabase()
  try {
    const { org, sale } = await setup(db)

    // Recording is unchanged: a member may insert.
    await db.exec(asUser(U.member))
    await db.query(`insert into sales(organization_id,lead_id,amount_minor,currency,created_by)
      select organization_id, id, 1000, 'EUR', '${U.member}' from leads where organization_id = '${org}'`)
    await db.exec(asSuperuser)

    for (const user of ['member', 'viewer', 'outsider'] as const) {
      const id = await sale(5000)
      assert.equal(await tryVoid(db, U[user], id), 0, `${user} cannot void`)
      const [row] = await rows(db, `select voided_at, voided_by, void_reason from sales where id = '${id}'`)
      assert.equal(row.voided_at, null, `${user}: the sale is still live`)
    }

    for (const user of ['owner', 'admin', 'platform'] as const) {
      const id = await sale(7000)
      assert.equal(await tryVoid(db, U[user], id), 1, `${user} can void`)
      const [row] = await rows(db, `select voided_at, voided_by, void_reason from sales where id = '${id}'`)
      assert.ok(row.voided_at, `${user}: voided`)
      assert.equal(row.voided_by, U[user], `${user}: the voider is the session user`)
      assert.equal(row.void_reason, 'synthetic correction')
    }
  } finally {
    await db.close()
  }
})

test('a reason is required, a void is permanent and a voider cannot edit the sale', async () => {
  const db = await commerceDatabase()
  try {
    const { sale } = await setup(db)
    const id = await sale(9000)
    await db.exec(asUser(U.admin))
    await assert.rejects(db.query(`update sales set voided_at = now() where id = '${id}'`), /./, 'no void without a reason')
    await assert.rejects(db.query(`update sales set amount_minor = 1 where id = '${id}'`), /cannot be edited/)
    await db.query(`update sales set void_reason = 'synthetic correction' where id = '${id}'`)
    await assert.rejects(db.query(`update sales set void_reason = 'changed' where id = '${id}'`), /./, 'a void cannot be rewritten')
    await db.exec(asSuperuser)
  } finally {
    await db.close()
  }
})

test('canVoidSale mirrors the database rule', () => {
  const ctx = (role: string | null, admin = false) => ({ session: { profile: { is_platform_admin: admin } }, role }) as any
  assert.equal(canVoidSale(ctx('owner')), true)
  assert.equal(canVoidSale(ctx('admin')), true)
  assert.equal(canVoidSale(ctx(null, true)), true)
  assert.equal(canVoidSale(ctx('member')), false)
  assert.equal(canVoidSale(ctx('viewer')), false)
  assert.equal(canVoidSale(ctx(null)), false)
})

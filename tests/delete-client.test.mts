import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { commerceDatabase } from './commerce-test-db.mts'

const HASH = 'a'.repeat(64)
const ADMIN = '00000000-0000-0000-0000-0000000000a1'
const OPERATOR = '00000000-0000-0000-0000-0000000000b2'

const ORG = (slug: string, kind: 'lead_generation' | 'ecommerce' = 'lead_generation') =>
  `insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country)
   values ('${slug}','${slug}','dental','EUR','Europe/Sofia','${kind}','bg','BG') returning id`

const LEAD = (org: string, name: string, isTest = false) =>
  `insert into leads(organization_id,name,phone_e164,email,consent_privacy,consent_marketing,event_id,is_test)
   values ('${org}','${name}','+359888112233','${name}@example.bg',true,true,'evt-${name}',${isTest}) returning id`

// Every table that carries organization_id, which is what "nothing of the client
// is left behind" has to mean. Listed here rather than discovered so that adding
// a tenant table without deciding how it is deleted shows up as a failure of the
// count test below, not as an orphan in production.
const TENANT_TABLES = [
  'api_keys',
  'organization_members',
  'leads',
  'lead_status_history',
  'appointments',
  'sales',
  'tracking_events',
  'integrations',
  'event_deliveries',
  'commerce_connections',
  'commerce_orders',
  'commerce_order_voids',
]

async function signedInAs(db: Awaited<ReturnType<typeof commerceDatabase>>, id: string, admin: boolean) {
  await db.exec(`insert into auth.users(id,email) values ('${id}','${id}@example.bg') on conflict do nothing`)
  await db.exec(`update profiles set is_platform_admin = ${admin} where id = '${id}'`)
  await db.exec(`set request.jwt.claim.sub = '${id}'`)
}

/** An ecommerce client with something in every table the platform keeps for one. */
async function fullClient(db: Awaited<ReturnType<typeof commerceDatabase>>, slug: string) {
  const query = async (sql: string) => (await db.query<Record<string, any>>(sql)).rows
  const [org] = await query(ORG(slug, 'ecommerce'))

  await query(
    `insert into api_keys(organization_id,name,key_prefix,key_hash)
     values ('${org.id}','landing','ca_sk_x','${slug.padEnd(64, '0')}')`,
  )
  const member = randomUUID()
  await db.exec(`insert into auth.users(id,email) values ('${member}','${slug}@example.bg')`)
  await query(
    `insert into organization_members(organization_id,user_id,role)
     values ('${org.id}','${member}','owner')`,
  )

  const [lead] = await query(LEAD(org.id, `${slug}-lead`))
  await query(`insert into sales(organization_id,lead_id,amount_minor,currency)
               values ('${org.id}','${lead.id}',400000,'EUR')`)
  await query(`insert into appointments(organization_id,lead_id,scheduled_at)
               values ('${org.id}','${lead.id}', now() + interval '1 day')`)

  const [destination] = await query(
    `insert into integrations(organization_id,provider,meta_pixel_id,meta_capi_token_encrypted,enabled,test_mode)
     values ('${org.id}','meta_capi','123456','encrypted',true,true) returning id`,
  )
  const [connection] = await query(
    `insert into commerce_connections(organization_id,integration_id,provider,name,signing_secret_encrypted,enabled,livemode,source_url,consent_notice_verified)
     values ('${org.id}','${destination.id}','stripe','Live','encrypted',true,true,'https://shop.example',true) returning id`,
  )
  const [order] = await query(
    `insert into commerce_orders(organization_id,connection_id,provider_event_id,provider_order_id,amount_minor,currency,currency_exponent,occurred_at,consent_marketing,match_data,source_url,livemode)
     values ('${org.id}','${connection.id}','evt_${slug}','pi_${slug}',1299,'EUR',2,now(),true,'{"em":"${HASH}"}','https://shop.example',true) returning id`,
  )
  await query(
    `insert into commerce_order_voids(organization_id,order_id,reason)
     values ('${org.id}','${order.id}','refunded in full')`,
  )
  return org.id as string
}

async function rowCounts(db: Awaited<ReturnType<typeof commerceDatabase>>, org: string) {
  const counts: Record<string, number> = {}
  for (const table of TENANT_TABLES) {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from ${table} where organization_id = '${org}'`,
    )
    counts[table] = rows[0].n
  }
  const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from organizations where id = '${org}'`)
  counts.organizations = rows[0].n
  return counts
}

test('deleting a client removes everything it owns and nothing that is anyone else’s', async () => {
  const db = await commerceDatabase()
  try {
    const gone = await fullClient(db, 'leaving')
    const stays = await fullClient(db, 'staying')

    // The fixture really did populate every table, otherwise "empty afterwards"
    // proves nothing.
    const before = await rowCounts(db, gone)
    for (const [table, n] of Object.entries(before)) {
      assert.ok(n > 0, `fixture left ${table} empty, so the test would pass without deleting it`)
    }
    const stayingBefore = await rowCounts(db, stays)

    await signedInAs(db, ADMIN, true)
    const { rows } = await db.query<{
      leads_deleted: number
      orders_deleted: number
      orphaned_user_ids: string[]
    }>(`select * from delete_client('${gone}', 'leaving')`)
    assert.equal(rows[0].leads_deleted, 1)
    assert.equal(rows[0].orders_deleted, 1)
    assert.equal(rows[0].orphaned_user_ids.length, 1, 'the one login that existed only for this client')

    const after = await rowCounts(db, gone)
    for (const [table, n] of Object.entries(after)) {
      assert.equal(n, 0, `${table} still holds rows for a deleted client`)
    }

    // The other tenant is exactly as it was. This is the assertion that matters.
    assert.deepEqual(await rowCounts(db, stays), stayingBefore)
  } finally {
    await db.close()
  }
})

test('a client that was never sent a lead can be deleted too', async () => {
  const db = await commerceDatabase()
  try {
    const [org] = (await db.query<Record<string, any>>(ORG('brand-new'))).rows
    await signedInAs(db, ADMIN, true)
    const { rows } = await db.query<{ leads_deleted: number; orphaned_user_ids: string[] }>(
      `select * from delete_client('${org.id}', 'brand-new')`,
    )
    assert.equal(rows[0].leads_deleted, 0)
    assert.deepEqual(rows[0].orphaned_user_ids, [], 'no members is an empty list, not null')
    assert.equal((await rowCounts(db, org.id)).organizations, 0)
  } finally {
    await db.close()
  }
})

test('only logins that exist solely for this client are handed back for removal', async () => {
  const db = await commerceDatabase()
  try {
    const query = async (sql: string) => (await db.query<Record<string, any>>(sql)).rows
    const [leaving] = await query(ORG('leaving-clinic'))
    const [other] = await query(ORG('other-clinic'))

    const sole = randomUUID() // belongs to this client and nowhere else
    const shared = randomUUID() // also belongs to another client
    const staff = randomUUID() // platform staff who happens to be a member
    for (const [id, tag] of [[sole, 'sole'], [shared, 'shared'], [staff, 'staff']] as const) {
      await db.exec(`insert into auth.users(id,email) values ('${id}','${tag}@example.bg')`)
      await query(`insert into organization_members(organization_id,user_id,role) values ('${leaving.id}','${id}','member')`)
    }
    await query(`insert into organization_members(organization_id,user_id,role) values ('${other.id}','${shared}','member')`)
    await db.exec(`update profiles set is_platform_admin = true where id = '${staff}'`)

    await signedInAs(db, ADMIN, true)
    const { rows } = await db.query<{ orphaned_user_ids: string[] }>(
      `select * from delete_client('${leaving.id}', 'leaving-clinic')`,
    )

    // Exactly the one login that would otherwise be left dangling. Returning a
    // platform admin or someone with another client would mean deleting a person
    // who still has somewhere to sign in to.
    assert.deepEqual(rows[0].orphaned_user_ids, [sole])

    // And what was kept is still intact: the shared user's other membership, and
    // both profiles.
    assert.equal(
      (await query(`select 1 from organization_members where user_id='${shared}' and organization_id='${other.id}'`)).length,
      1,
    )
    assert.equal((await query(`select 1 from profiles where id in ('${shared}','${staff}')`)).length, 2)
  } finally {
    await db.close()
  }
})

test('the slug has to match the client, so a stale id cannot delete the wrong one', async () => {
  const db = await commerceDatabase()
  try {
    const [org] = (await db.query<Record<string, any>>(ORG('real-name'))).rows
    await signedInAs(db, ADMIN, true)
    await assert.rejects(db.query(`select * from delete_client('${org.id}', 'something-else')`), /slug does not match/)
    await assert.rejects(
      db.query(`select * from delete_client('00000000-0000-0000-0000-000000000099', 'real-name')`),
      /unknown organisation/,
    )
    assert.equal((await rowCounts(db, org.id)).organizations, 1)
  } finally {
    await db.close()
  }
})

test('only a signed-in platform admin can delete a client', async () => {
  const db = await commerceDatabase()
  try {
    const id = await fullClient(db, 'guarded')

    // Nobody signed in: server code has no business deleting a client unprompted.
    await db.exec(`set request.jwt.claim.sub = ''`)
    await assert.rejects(db.query(`select * from delete_client('${id}', 'guarded')`), /not authorised/)

    // Signed in, but a clinic operator rather than platform staff.
    await signedInAs(db, OPERATOR, false)
    await assert.rejects(db.query(`select * from delete_client('${id}', 'guarded')`), /not authorised/)

    await db.exec(`set request.jwt.claim.sub = ''`)
    const counts = await rowCounts(db, id)
    for (const [table, n] of Object.entries(counts)) assert.ok(n > 0, `${table} was touched by a refused call`)
  } finally {
    await db.close()
  }
})

test('commerce history is still immutable for everyone else afterwards', async () => {
  const db = await commerceDatabase()
  try {
    const gone = await fullClient(db, 'goodbye')
    const stays = await fullClient(db, 'remains')
    await signedInAs(db, ADMIN, true)
    await db.query(`select * from delete_client('${gone}', 'goodbye')`)

    // The erasure flag is transaction-local. If it leaked, every other client's
    // financial record would become deletable by hand.
    const { rows } = await db.query<{ id: string }>(`select id from commerce_orders where organization_id='${stays}'`)
    await assert.rejects(db.exec(`delete from commerce_orders where id='${rows[0].id}'`), /immutable/)
  } finally {
    await db.close()
  }
})

test('a blocker added later fails the whole delete instead of leaving half a client', async () => {
  const db = await commerceDatabase()
  try {
    const id = await fullClient(db, 'half-way')
    // What a future migration might add: a tenant table that references
    // organizations without a cascade.
    await db.exec(`create table future_thing (organization_id uuid not null references organizations(id))`)
    await db.exec(`insert into future_thing(organization_id) values ('${id}')`)

    const before = await rowCounts(db, id)
    await signedInAs(db, ADMIN, true)
    await assert.rejects(db.query(`select * from delete_client('${id}', 'half-way')`), /foreign key|violates/i)

    // Nothing was removed, including the rows the function had already deleted
    // before it reached the one that blocked it.
    assert.deepEqual(await rowCounts(db, id), before)
  } finally {
    await db.close()
  }
})

test('every non-cascading reference to organizations is one delete_client knows about', async () => {
  const db = await commerceDatabase()
  try {
    // 0016 declares these two without `on delete cascade`, and delete_client
    // removes their rows by hand. A new entry here means a new table that
    // delete_client has not been taught to remove, and it would fail in
    // production the first time someone deleted a client that had data in it.
    // `on delete set null` is left out: it cannot block a delete. The agency's
    // marketing client (0038) keeps its row and simply loses the link.
    const { rows } = await db.query<{ tbl: string }>(
      `select c.conrelid::regclass::text as tbl
         from pg_constraint c
        where c.contype = 'f'
          and c.confrelid = 'public.organizations'::regclass
          and c.confdeltype not in ('c', 'n')
        order by 1`,
    )
    assert.deepEqual(
      rows.map((r) => r.tbl),
      ['commerce_connections', 'commerce_orders'],
      'organizations gained a non-cascading reference: teach delete_client to remove it, then update this list',
    )
  } finally {
    await db.close()
  }
})

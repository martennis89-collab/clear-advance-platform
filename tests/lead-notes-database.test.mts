import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { commerceDatabase } from './commerce-test-db.mts'

/**
 * Agency working notes (migration 0031). The rules worth pinning are the ones a
 * page cannot be trusted with: only platform admins read or write them, a clinic
 * user - even an owner of that very organisation - sees nothing, a note cannot be
 * attached to another client's lead, and notes go with the lead.
 */

async function seed() {
  const db = await commerceDatabase()
  const org = async (slug: string) =>
    (await db.query<{ id: string }>(
      `insert into public.organizations (name, slug, industry, currency, timezone, locale, default_phone_country, client_type)
       values ($1, $1, 'dental', 'EUR', 'Europe/Sofia', 'bg', 'BG', 'lead_generation') returning id`,
      [slug],
    )).rows[0].id
  const lead = async (organization: string) =>
    (await db.query<{ id: string }>(
      `insert into public.leads (organization_id, name, phone_e164, consent_privacy) values ($1, 'Мария', '+359888123456', true) returning id`,
      [organization],
    )).rows[0].id
  const user = async (email: string, admin: boolean) => {
    const id = crypto.randomUUID()
    await db.query(`insert into auth.users (id, email) values ($1, $2)`, [id, email])
    if (admin) await db.query(`update public.profiles set is_platform_admin = true where id = $1`, [id])
    return id
  }
  const a = await org('clinic-a')
  const b = await org('clinic-b')
  const leadA = await lead(a)
  const leadB = await lead(b)
  const admin = await user('agency@example.com', true)
  const clinic = await user('reception@example.bg', false)
  await db.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, 'owner')`, [a, clinic])
  return { db, a, b, leadA, leadB, admin, clinic }
}

const as = async (db: Awaited<ReturnType<typeof commerceDatabase>>, user: string) => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${user}', false); set role authenticated;`)
}

test('a platform admin can write a note and read it back, authored as themselves', async () => {
  const { db, a, leadA, admin } = await seed()
  await as(db, admin)
  await db.query(
    `insert into public.lead_notes (organization_id, lead_id, body, created_by) values ($1, $2, 'Звънях, чакам обратно обаждане', $3)`,
    [a, leadA, admin],
  )
  const { rows } = await db.query<{ body: string; created_by: string }>(
    `select body, created_by from public.lead_notes where lead_id = $1`,
    [leadA],
  )
  assert.equal(rows.length, 1)
  assert.equal(rows[0].body, 'Звънях, чакам обратно обаждане')
  assert.equal(rows[0].created_by, admin)
})

test('the author defaults to the signed-in user', async () => {
  const { db, a, leadA, admin } = await seed()
  await as(db, admin)
  await db.query(`insert into public.lead_notes (organization_id, lead_id, body) values ($1, $2, 'x')`, [a, leadA])
  const { rows } = await db.query<{ created_by: string }>(`select created_by from public.lead_notes`)
  assert.equal(rows[0].created_by, admin)
})

test('a note cannot be written under someone else\'s name', async () => {
  const { db, a, leadA, admin, clinic } = await seed()
  await as(db, admin)
  await assert.rejects(
    db.query(`insert into public.lead_notes (organization_id, lead_id, body, created_by) values ($1, $2, 'x', $3)`, [a, leadA, clinic]),
  )
})

test('a clinic user cannot read or write notes, even in their own organisation', async () => {
  const { db, a, leadA, admin, clinic } = await seed()
  await as(db, admin)
  await db.query(`insert into public.lead_notes (organization_id, lead_id, body) values ($1, $2, 'internal')`, [a, leadA])

  await as(db, clinic)
  const { rows } = await db.query(`select * from public.lead_notes`)
  assert.equal(rows.length, 0, 'RLS hides the notes from a clinic owner')
  await assert.rejects(
    db.query(`insert into public.lead_notes (organization_id, lead_id, body, created_by) values ($1, $2, 'mine', $3)`, [a, leadA, clinic]),
  )
})

test('a clinic user cannot delete a note', async () => {
  const { db, a, leadA, admin, clinic } = await seed()
  await as(db, admin)
  await db.query(`insert into public.lead_notes (organization_id, lead_id, body) values ($1, $2, 'internal')`, [a, leadA])
  await as(db, clinic)
  await db.query(`delete from public.lead_notes`)
  await as(db, admin)
  const { rows } = await db.query(`select * from public.lead_notes`)
  assert.equal(rows.length, 1)
})

test('a note cannot be attached to another client\'s lead', async () => {
  const { db, a, leadB, admin } = await seed()
  await as(db, admin)
  await assert.rejects(
    db.query(`insert into public.lead_notes (organization_id, lead_id, body) values ($1, $2, 'wrong client')`, [a, leadB]),
  )
})

test('empty and oversized notes are refused, and a note cannot be edited', async () => {
  const { db, a, leadA, admin } = await seed()
  await as(db, admin)
  await assert.rejects(db.query(`insert into public.lead_notes (organization_id, lead_id, body) values ($1, $2, '   ')`, [a, leadA]))
  await assert.rejects(
    db.query(`insert into public.lead_notes (organization_id, lead_id, body) values ($1, $2, $3)`, [a, leadA, 'x'.repeat(2001)]),
  )
  await db.query(`insert into public.lead_notes (organization_id, lead_id, body) values ($1, $2, 'ok')`, [a, leadA])
  await assert.rejects(db.query(`update public.lead_notes set body = 'changed'`))
})

test('a platform admin can remove a mistyped note', async () => {
  const { db, a, leadA, admin } = await seed()
  await as(db, admin)
  await db.query(`insert into public.lead_notes (organization_id, lead_id, body) values ($1, $2, 'oops')`, [a, leadA])
  await db.query(`delete from public.lead_notes`)
  const { rows } = await db.query(`select * from public.lead_notes`)
  assert.equal(rows.length, 0)
})

test('notes go with the lead when it is deleted', async () => {
  const { db, a, leadA, admin } = await seed()
  await as(db, admin)
  await db.query(`insert into public.lead_notes (organization_id, lead_id, body) values ($1, $2, 'gone with the lead')`, [a, leadA])
  await db.exec(`reset role`)
  await db.exec(`select set_config('app.erasing', 'on', false)`)
  await db.query(`delete from public.leads where id = $1`, [leadA])
  const { rows } = await db.query(`select * from public.lead_notes`)
  assert.equal(rows.length, 0)
})

test('0031 can be applied again to a database that already has it', async () => {
  const { db } = await seed()
  await db.exec(`reset role`)
  await db.exec(await readFile('supabase/migrations/0031_lead_notes.sql', 'utf8'))
  const { rows } = await db.query(`select count(*)::int as n from pg_policies where tablename = 'lead_notes'`)
  assert.equal((rows[0] as { n: number }).n, 3)
})

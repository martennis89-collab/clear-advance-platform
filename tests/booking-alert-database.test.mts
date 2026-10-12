import assert from 'node:assert/strict'
import test from 'node:test'
import { commerceDatabase } from './commerce-test-db.mts'

/**
 * The alert's "first one wins" rests on one UPDATE ... WHERE clinic_alerted_at IS
 * NULL AND status = 'qualified'. This runs that statement, the same one the
 * Server Action issues through Supabase, against the real migrations so a
 * rewritten migration cannot quietly break the once-only guarantee.
 */

const CLAIM = `update public.leads set clinic_alerted_at = now()
  where id = $1 and organization_id = $2 and status = 'qualified' and clinic_alerted_at is null
  returning id`

async function seed() {
  const db = await commerceDatabase()
  const { rows: orgs } = await db.query<{ id: string }>(
    `insert into public.organizations (name, slug, industry, currency, timezone, locale, default_phone_country, client_type, booking_alert_email)
     values ('Clinic', 'clinic', 'dental', 'EUR', 'Europe/Sofia', 'bg', 'BG', 'lead_generation', 'reception@example.bg')
     returning id`,
  )
  const org = orgs[0].id
  const { rows: leads } = await db.query<{ id: string }>(
    `insert into public.leads (organization_id, name, phone_e164, consent_privacy) values ($1, 'Мария', '+359888123456', true) returning id`,
    [org],
  )
  return { db, org, lead: leads[0].id }
}

test('the new columns exist and start empty', async () => {
  const { db, org, lead } = await seed()
  const o = await db.query<{ booking_alert_email: string }>(`select booking_alert_email from public.organizations where id = $1`, [org])
  assert.equal(o.rows[0].booking_alert_email, 'reception@example.bg')
  const l = await db.query<{ booking_note: string | null; clinic_alerted_at: string | null }>(
    `select booking_note, clinic_alerted_at from public.leads where id = $1`,
    [lead],
  )
  assert.equal(l.rows[0].booking_note, null)
  assert.equal(l.rows[0].clinic_alerted_at, null)
})

test('a lead that is not Qualified cannot be claimed', async () => {
  const { db, org, lead } = await seed()
  assert.equal((await db.query(CLAIM, [lead, org])).rows.length, 0)
})

test('only the first claim on a Qualified lead wins', async () => {
  const { db, org, lead } = await seed()
  await db.query(`update public.leads set status = 'qualified' where id = $1`, [lead])
  assert.equal((await db.query(CLAIM, [lead, org])).rows.length, 1)
  assert.equal((await db.query(CLAIM, [lead, org])).rows.length, 0)
})

test('moving away and back to Qualified does not allow a second alert', async () => {
  const { db, org, lead } = await seed()
  await db.query(`update public.leads set status = 'qualified' where id = $1`, [lead])
  await db.query(CLAIM, [lead, org])
  await db.query(`update public.leads set status = 'booked' where id = $1`, [lead])
  await db.query(`update public.leads set status = 'qualified' where id = $1`, [lead])
  assert.equal((await db.query(CLAIM, [lead, org])).rows.length, 0)
})

test('releasing the claim after a failed send lets a retry through', async () => {
  const { db, org, lead } = await seed()
  await db.query(`update public.leads set status = 'qualified' where id = $1`, [lead])
  await db.query(CLAIM, [lead, org])
  await db.query(`update public.leads set clinic_alerted_at = null where id = $1`, [lead])
  assert.equal((await db.query(CLAIM, [lead, org])).rows.length, 1)
})

test('a claim scoped to another organisation matches nothing', async () => {
  const { db, lead } = await seed()
  await db.query(`update public.leads set status = 'qualified' where id = $1`, [lead])
  assert.equal((await db.query(CLAIM, [lead, '00000000-0000-0000-0000-000000000000'])).rows.length, 0)
})

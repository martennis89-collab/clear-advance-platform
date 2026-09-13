import assert from 'node:assert/strict'
import test from 'node:test'
import type { PGlite } from '@electric-sql/pglite'
import { commerceDatabase } from './commerce-test-db.mts'

/**
 * The tenancy guarantees of partner provisioning, proved against the real
 * migrations rather than a mock. A partner key creates tenants, so what it
 * cannot reach matters more than what it can.
 */

async function partner(db: PGlite, slug: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    'insert into public.partners (slug, name) values ($1, $2) returning id', [slug, slug],
  )
  return rows[0].id
}

let keySeq = 0
async function provision(db: PGlite, partnerId: string, ref: string, name = 'Clinic') {
  keySeq += 1
  const hash = keySeq.toString(16).padStart(64, '0')
  const { rows } = await db.query<{ r_organization_id: string; r_slug: string; r_created: boolean }>(
    'select * from public.partner_provision_organization($1, $2, $3, $4, $5, $6, $7)',
    [partnerId, ref, name, `p-${ref}-${keySeq}`.toLowerCase(), 'Zubite', hash.slice(0, 12), hash],
  )
  return { ...rows[0], hash }
}

async function activePartnerKeys(db: PGlite, orgId: string, partnerId: string) {
  const { rows } = await db.query<{ key_hash: string }>(
    `select key_hash from public.api_keys
     where organization_id = $1 and minted_by_partner_id = $2 and revoked_at is null`,
    [orgId, partnerId],
  )
  return rows.map((row) => row.key_hash)
}

test('first call creates a managed lead-generation organisation with one key', async () => {
  const db = await commerceDatabase()
  const zubite = await partner(db, 'zubite')
  const result = await provision(db, zubite, 'clinic-1', 'Дентален център')

  assert.equal(result.r_created, true)
  const { rows } = await db.query<Record<string, string>>(
    'select * from public.organizations where id = $1', [result.r_organization_id],
  )
  const org = rows[0]
  assert.equal(org.name, 'Дентален център')
  assert.equal(org.managed_by_partner_id, zubite)
  assert.equal(org.external_ref, 'clinic-1')
  assert.deepEqual(
    [org.client_type, org.industry, org.currency, org.timezone, org.locale, org.default_phone_country],
    ['lead_generation', 'dental', 'EUR', 'Europe/Sofia', 'bg', 'BG'],
  )
  assert.deepEqual(await activePartnerKeys(db, result.r_organization_id, zubite), [result.hash])
})

test('calling again returns the same organisation and replaces its key', async () => {
  const db = await commerceDatabase()
  const zubite = await partner(db, 'zubite')
  const first = await provision(db, zubite, 'clinic-1')
  const second = await provision(db, zubite, 'clinic-1')

  assert.equal(second.r_organization_id, first.r_organization_id)
  assert.equal(second.r_created, false)
  assert.deepEqual(await activePartnerKeys(db, first.r_organization_id, zubite), [second.hash])
  const { rows } = await db.query('select count(*)::int as n from public.organizations where external_ref = $1', ['clinic-1'])
  assert.equal((rows[0] as { n: number }).n, 1)
})

test('a key an administrator minted by hand survives re-provisioning', async () => {
  const db = await commerceDatabase()
  const zubite = await partner(db, 'zubite')
  const first = await provision(db, zubite, 'clinic-1')
  await db.query(
    `insert into public.api_keys (organization_id, name, key_prefix, key_hash)
     values ($1, 'Landing page', 'ca_sk_manual', 'manual-hash')`,
    [first.r_organization_id],
  )
  await provision(db, zubite, 'clinic-1')

  const { rows } = await db.query<{ revoked_at: string | null }>(
    `select revoked_at from public.api_keys where key_hash = 'manual-hash'`,
  )
  assert.equal(rows[0].revoked_at, null)
})

test('a partner cannot reach an organisation it did not create', async () => {
  const db = await commerceDatabase()
  const zubite = await partner(db, 'zubite')
  const other = await partner(db, 'other-partner')

  // An existing client connected by hand, like Kamborlieva: no partner at all.
  const { rows: unmanaged } = await db.query<{ id: string }>(
    `insert into public.organizations (name, slug, industry, currency, timezone, locale, default_phone_country, client_type)
     values ('Existing Clinic', 'existing-clinic', 'dental', 'EUR', 'Europe/Sofia', 'bg', 'BG', 'lead_generation')
     returning id`,
  )
  await db.query(
    `insert into public.api_keys (organization_id, name, key_prefix, key_hash)
     values ($1, 'Landing page', 'ca_sk_exist', 'existing-hash')`, [unmanaged[0].id],
  )

  const theirs = await provision(db, other, 'shared-ref')
  const ours = await provision(db, zubite, 'shared-ref')

  // Same reference, different partner: a different organisation, and ours did
  // not revoke theirs.
  assert.notEqual(ours.r_organization_id, theirs.r_organization_id)
  assert.deepEqual(await activePartnerKeys(db, theirs.r_organization_id, other), [theirs.hash])

  const { rows } = await db.query<{ revoked_at: string | null; managed_by_partner_id: string | null }>(
    `select k.revoked_at, o.managed_by_partner_id
     from public.api_keys k join public.organizations o on o.id = k.organization_id
     where k.key_hash = 'existing-hash'`,
  )
  assert.equal(rows[0].revoked_at, null)
  assert.equal(rows[0].managed_by_partner_id, null)
})

test('only the service role may call the provisioning function', async () => {
  const db = await commerceDatabase()
  const zubite = await partner(db, 'zubite')
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`)
    await assert.rejects(() => provision(db, zubite, `denied-${role}`), role)
    await db.exec('reset role')
  }
})

test('a managed organisation must carry its reference, and an unmanaged one must not', async () => {
  const db = await commerceDatabase()
  const zubite = await partner(db, 'zubite')
  await assert.rejects(() => db.query(
    `insert into public.organizations (name, slug, industry, currency, timezone, locale, default_phone_country, client_type, managed_by_partner_id)
     values ('x', 'no-ref', 'dental', 'EUR', 'Europe/Sofia', 'bg', 'BG', 'lead_generation', $1)`, [zubite],
  ))
  await assert.rejects(() => db.query(
    `insert into public.organizations (name, slug, industry, currency, timezone, locale, default_phone_country, client_type, external_ref)
     values ('x', 'no-partner', 'dental', 'EUR', 'Europe/Sofia', 'bg', 'BG', 'lead_generation', 'orphan-ref')`,
  ))
})

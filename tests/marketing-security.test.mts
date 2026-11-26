import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { guessMapping, planPerformanceImport } from '../lib/marketing/csv.ts'
import { refreshOpportunities } from '../lib/marketing/opportunities.ts'
import { MarketingError, assignTreatment, createBrief, evaluateExperiment, importPerformance, promoteLearning, publishPlaybook, recordAsset, type NewBrief } from '../lib/marketing/service.ts'
import { commerceDatabase } from './commerce-test-db.mts'
import { book, clinic, database, lead, rows, user, type Clinic } from './followup-harness.mts'
import { APPEND_ONLY, CONFIG, PERSONAL, as, library, mktClient, mktTables, sqlAs, staff, type Database, type Library, type MktClient } from './marketing-harness.mts'

/**
 * Who can reach the Marketing OS, and what each of them can do there, decided
 * by the database. Every statement below runs as the `authenticated` role with
 * one user's id in the JWT claim, which is exactly what the application's own
 * client does, so a screen that forgets to hide a button changes nothing here.
 *
 * Tables are read from the catalogue, never listed by hand, so a mkt_ table
 * added later is covered the day it is added.
 */

const TODAY = '2026-11-25'
const DENIED = '42501'
const one = async <T = Record<string, unknown>,>(db: Database, sql: string, args: unknown[] = []): Promise<T> => (await rows<T>(db, sql, args))[0]
const count = async (db: Database, sql: string, args: unknown[] = []): Promise<number> => Number((await one<{ n: number }>(db, `select count(*)::int as n from ${sql}`, args)).n)

interface World {
  lib: Library
  admin: string
  director: string
  client: MktClient
  ctId: string
  clinic: Clinic
  briefId: string
  assetId: string
  campaignId: string
  experimentId: string
  learningId: string
  offerId: string
  reportId: string
}

const briefFor = (w: Pick<World, 'lib' | 'client' | 'ctId'>, o: Partial<NewBrief> = {}): NewBrief => ({
  clientId: w.client.id, clientTreatmentId: w.ctId, conceptId: w.lib.concept[`${w.lib.code}-A01-C01`], angleId: w.lib.angle[`${w.lib.code}-A01`],
  hookId: w.lib.hook[`${w.lib.code}-A01-C01/H01`], offerId: null, awareness: 2, format: 'static_4x5', cta: '', visualDirection: '', objective: 'Consultations', ...o,
})

let made: Promise<World> | null = null
/**
 * One populated workspace for the whole file: a library, a client linked to a
 * real clinic with leads, and at least one row in every kind of table, written
 * through the services where a service exists. "Reads zero rows" means
 * something only when there are rows to read.
 */
function world(db: Database): Promise<World> {
  made ??= (async () => {
    const admin = await user(db, true)
    const lib = await library(db, 'SEC', admin)
    const director = await staff(db, 'director')
    const me = as(db, director)
    const c = await clinic(db, { module: false })
    const client = await mktClient(db, { organizationId: c.id, name: 'Secured Dental' })
    const ct = await assignTreatment(me, client.id, lib.treatmentId, TODAY)
    const w = { lib, client, ctId: ct.id }
    const brief = await createBrief(me, briefFor(w))
    const { asset } = await recordAsset(me, { clientId: client.id, briefId: brief.id, title: 'Image', kind: 'image', source: 'upload', storagePath: 'sec/1.png', rightsConfirmed: true })
    const header = ['Day', 'Campaign name', 'Ad name', 'Amount spent', 'Impressions']
    await importPerformance(me, client.id, planPerformanceImport([header, ['2020-10-01', 'Leads', 'Ad one', '10', '1000']], guessMapping(header)), 'sec.csv')
    const campaign = await one<{ id: string }>(db, `select id from public.mkt_campaigns where client_id = $1`, [client.id])
    const experiment = await one<{ id: string }>(db, `insert into public.mkt_experiments (client_id, client_treatment_id, concept_id, title, category, status) values ($1, $2, $3, 'Secured test', 'concept', 'running') returning id`, [client.id, ct.id, lib.concept['SEC-A01-C01']])
    const { learningId } = await evaluateExperiment(me, experiment.id, { result: 'Ran.', evidenceStatus: 'inconclusive', confidence: 'low', decision: 'Keep.', learning: 'Nothing yet.', nextAction: 'Run longer', figures: {} }, director)
    await refreshOpportunities(me, '2026-11-25T09:00:00.000Z')
    const offer = await one<{ id: string }>(db, `insert into public.mkt_offers (client_id, title) values ($1, 'Consultation') returning id`, [client.id])
    const report = await one<{ id: string }>(db, `insert into public.mkt_reports (client_id, title, period_from, period_to) values ($1, 'October', '2026-10-01', '2026-10-31') returning id`, [client.id])
    await db.query(`insert into public.mkt_client_overrides (client_treatment_id, entity_type, entity_id, fields) values ($1, 'concept', $2, '{"idea":"Own"}')`, [ct.id, lib.concept['SEC-A01-C02']])
    await db.query(`insert into public.mkt_experiment_variants (experiment_id, label) values ($1, 'A')`, [experiment.id])
    await db.query(`insert into public.mkt_research (advertiser, copy) values ('Another clinic', 'Their ad')`)
    await db.query(`insert into public.mkt_comments (entity_type, entity_id, body, author_id) values ('brief', $1, 'Looks right', $2)`, [brief.id, director])
    await db.query(`insert into public.mkt_commercial_models (client_id, name, inputs) values ($1, 'Base case', '{}')`, [client.id])
    await db.query(`insert into public.mkt_sync_runs (provider, kind, status) values ('meta', 'insights', 'ok')`)
    await db.query(`insert into public.mkt_ai_usage (user_id, purpose, provider) values ($1, 'brief', 'none')`, [director])
    await db.query(`insert into public.mkt_notifications (user_id, title) values ($1, 'For the director')`, [director])
    await db.query(`insert into public.mkt_saved_views (user_id, area, name, href) values ($1, 'matrix', 'Mine', '/marketing/matrix')`, [director])
    await db.query(`insert into public.mkt_ai_messages (conversation_id, user_id, role, content) values (gen_random_uuid(), $1, 'user', 'A private question')`, [director])
    // The clinic's own data: enquiries, a booking, a sale. None of it is the marketing team's to read.
    const first = await lead(db, c.id, { created_at: '2026-11-10T09:00:00Z' })
    const second = await lead(db, c.id, { created_at: '2026-11-11T09:00:00Z' })
    await db.query(`update public.leads set campaign_id = 'cmp', ad_id = 'ad', status = 'qualified' where id = $1`, [first])
    await book(db, c.id, second, '2026-11-20T09:00:00Z')
    await db.query(`insert into public.sales (organization_id, lead_id, amount_minor, currency) values ($1, $2, 300000, 'EUR')`, [c.id, second])
    return { lib, admin, director, client, ctId: ct.id, clinic: c, briefId: brief.id, assetId: asset.id, campaignId: campaign.id, experimentId: experiment.id, learningId: learningId!, offerId: offer.id, reportId: report.id }
  })()
  return made
}

const WINDOW = { p_from: '2026-11-01T00:00:00Z', p_to: '2026-12-01T00:00:00Z' }

// ------------------------------------------------------------ the boundary
test('every mkt_ table has row level security on, and anon has no privilege on any of them', async () => {
  const db = await database()
  await world(db)
  const tables = await mktTables(db)
  // The catalogue really is being read: the ones we know of are all there.
  for (const known of ['mkt_staff', 'mkt_settings', 'mkt_clients', 'mkt_briefs', 'mkt_assets', 'mkt_ads', 'mkt_performance', 'mkt_experiments', 'mkt_opportunities', ...PERSONAL, ...APPEND_ONLY, ...CONFIG]) assert.ok(tables.includes(known), known)
  assert.ok(tables.length >= 36, `only ${tables.length} mkt_ tables found`)

  const state = await rows<{ relname: string; relrowsecurity: boolean; policies: number }>(db,
    `select c.relname, c.relrowsecurity, (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
       from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'mkt\\_%'`)
  assert.equal(state.length, tables.length)
  for (const t of state) {
    assert.equal(t.relrowsecurity, true, `${t.relname} has row level security off`)
    assert.ok(t.policies >= 1, `${t.relname} has no policy`)
  }
  // No policy on any of them is open to anon or to everybody.
  const loose = await rows(db, `select tablename, policyname from pg_policies where schemaname = 'public' and tablename like 'mkt\\_%' and (roles && array['anon', 'public']::name[])`)
  assert.deepEqual(loose, [])

  for (const t of tables) {
    for (const privilege of ['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) {
      const { held } = await one<{ held: boolean }>(db, `select has_table_privilege('anon', $1, $2) as held`, [`public.${t}`, privilege])
      assert.equal(held, false, `anon holds ${privilege} on ${t}`)
    }
    const read = await sqlAs(db, null, `select 1 from public.${t} limit 1`, [], 'anon')
    assert.equal(read.error?.code, DENIED, t)
  }
  // The functions that cross into the CRM, the search and the staff list cannot be called signed out.
  for (const fn of ['mkt_funnel(uuid, timestamptz, timestamptz)', 'mkt_organizations()', 'mkt_search(text)', 'mkt_people()']) {
    for (const role of ['anon', 'public']) {
      const { held } = await one<{ held: boolean }>(db, `select has_function_privilege($1, $2, 'execute') as held`, [role, `public.${fn}`])
      assert.equal(held, false, `${role} may execute ${fn}`)
    }
  }
})

/** Someone who is not marketing staff: nothing of the workspace, by any route. */
async function assertLockedOut(db: Database, w: World, who: string, label: string) {
  const tables = await mktTables(db)
  let withRows = 0
  for (const t of tables) {
    const real = await count(db, `public.${t}`)
    if (real > 0) withRows++
    const read = await sqlAs<{ n: number }>(db, who, `select count(*)::int as n from public.${t}`)
    // Either the role may not select at all, or row level security shows it nothing.
    assert.ok(read.error?.code === DENIED || (read.error === null && read.rows[0].n === 0), `${label} reads ${read.rows[0]?.n} rows of ${t} (${read.error?.message ?? 'no error'})`)

    const write = await sqlAs(db, who, `insert into public.${t} default values`)
    assert.equal(write.error?.code, DENIED, `${label} inserting into ${t}: ${write.error?.message ?? 'was allowed'}`)
    assert.equal(await count(db, `public.${t}`), real, t)

    // Nothing is visible, so nothing can be changed or removed either.
    for (const statement of [`delete from public.${t}`, `update public.${t} set ${await firstColumn(db, t)} = ${await firstColumn(db, t)}`]) {
      const changed = await sqlAs(db, who, `${statement} returning 1`)
      assert.ok(changed.error?.code === DENIED || changed.rows.length === 0, `${label}: ${statement}`)
    }
    assert.equal(await count(db, `public.${t}`), real, t)
  }
  // The check above is about real data, not about empty tables.
  assert.ok(withRows >= 34, `only ${withRows} of ${tables.length} mkt_ tables hold rows`)

  const client = as(db, who)
  assert.deepEqual((await client.rpc('mkt_funnel', { p_org: w.clinic.id, ...WINDOW })).data, [])
  assert.deepEqual((await client.rpc('mkt_organizations', {})).data, [])
  assert.deepEqual((await client.rpc('mkt_people', {})).data, [])
  for (const q of ['Secured', 'SEC', 'Image', 'Leads']) assert.deepEqual((await client.rpc('mkt_search', { q })).data, [], q)
  // The services refuse too, with a message for a person rather than a stack trace.
  await assert.rejects(createBrief(client, briefFor(w)), MarketingError)
  await assert.rejects(recordAsset(client, { clientId: w.client.id, title: 'x', kind: 'image', source: 'upload', storagePath: 'x' }), MarketingError)
}

const firstColumns = new Map<string, string>()
async function firstColumn(db: Database, table: string): Promise<string> {
  if (!firstColumns.has(table)) {
    const { column_name } = await one<{ column_name: string }>(db, `select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER' order by ordinal_position limit 1`, [table])
    firstColumns.set(table, `"${column_name}"`)
  }
  return firstColumns.get(table)!
}

test('a clinic\'s owner reads nothing of the Marketing OS and writes nothing to it, although the clinic is a marketing client', async () => {
  const db = await database()
  const w = await world(db)
  // The owner of the very organisation this marketing client is linked to.
  await assertLockedOut(db, w, w.clinic.owner, 'clinic owner')
  await assertLockedOut(db, w, w.clinic.reception, 'clinic member')
  // And they still have their own clinic: this is not a user who can read nothing at all.
  assert.equal((await sqlAs<{ n: number }>(db, w.clinic.owner, `select count(*)::int as n from public.leads where organization_id = $1`, [w.clinic.id])).rows[0].n, 2)
})

test('a signed-in user with no relationship to anything reads nothing and writes nothing', async () => {
  const db = await database()
  const w = await world(db)
  await assertLockedOut(db, w, await user(db), 'stranger')
})

test('a deactivated member of staff is locked out like anyone else, from the moment they are deactivated', async () => {
  const db = await database()
  const w = await world(db)
  const leaver = await staff(db, 'director')
  assert.ok((await sqlAs<{ n: number }>(db, leaver, `select count(*)::int as n from public.mkt_clients`)).rows[0].n > 0)
  assert.ok(((await as(db, leaver).rpc('mkt_funnel', { p_org: w.clinic.id, ...WINDOW })).data as unknown[]).length > 0)
  await db.query(`update public.mkt_staff set active = false where user_id = $1`, [leaver])
  await assertLockedOut(db, w, leaver, 'deactivated director')
  // They are no longer offered as someone to assign work to.
  assert.ok(!((await as(db, w.director).rpc('mkt_people', {})).data as { id: string }[]).some((p) => p.id === leaver))
})

// ------------------------------------------- marketing access, not patients
test('marketing staff who are not platform admins read the workspace and get counts, and cannot read one patient or one clinic', async () => {
  const db = await database()
  const w = await world(db)
  const me = as(db, w.director)
  assert.equal((await one<{ is_platform_admin: boolean }>(db, `select is_platform_admin from public.profiles where id = $1`, [w.director])).is_platform_admin, false)

  // The workspace: every table that holds rows shows them (personal tables show the director's own).
  for (const t of await mktTables(db)) {
    const real = await count(db, `public.${t}`)
    const seen = await sqlAs<{ n: number }>(db, w.director, `select count(*)::int as n from public.${t}`)
    assert.equal(seen.error, null, t)
    if (PERSONAL.includes(t)) assert.ok(seen.rows[0].n >= 1 && seen.rows[0].n <= real, t)
    else assert.equal(seen.rows[0].n, real, t)
  }

  // Counts from the CRM, for the clinic the client is linked to.
  const funnel = (await me.rpc('mkt_funnel', { p_org: w.clinic.id, ...WINDOW })).data as Record<string, unknown>[]
  assert.deepEqual(funnel.sort((a, b) => String(a.campaign_ref).localeCompare(String(b.campaign_ref))), [
    { campaign_ref: 'cmp', ad_ref: 'ad', leads: 1, contacted: 1, qualified: 1, booked: 0, attended: 0, won: 0, lost: 0, sales_count: 0, sales_minor: 0, currency: null },
    { campaign_ref: null, ad_ref: null, leads: 1, contacted: 1, qualified: 1, booked: 1, attended: 1, won: 1, lost: 0, sales_count: 1, sales_minor: 300000, currency: 'EUR' },
  ])
  assert.ok(((await me.rpc('mkt_organizations', {})).data as { id: string }[]).some((o) => o.id === w.clinic.id))

  // And not one row of the clinic's own data, in any table that belongs to an organisation.
  const tenant = await rows<{ table_name: string }>(db, `select distinct c.table_name from information_schema.columns c join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public' and c.column_name = 'organization_id' and c.table_name not like 'mkt\\_%' order by 1`)
  assert.ok(tenant.length >= 10)
  const held: string[] = []
  for (const { table_name } of tenant) {
    if (await count(db, `public."${table_name}"`) > 0) held.push(table_name)
    const seen = await sqlAs<{ n: number }>(db, w.director, `select count(*)::int as n from public."${table_name}"`)
    assert.ok(seen.error?.code === DENIED || (seen.error === null && seen.rows[0].n === 0), `the director reads ${seen.rows[0]?.n} rows of ${table_name}`)
  }
  // The tables that matter most do hold rows here, so "zero" was earned.
  for (const t of ['leads', 'lead_status_history', 'appointments', 'sales', 'tracking_events', 'organization_members']) assert.ok(held.includes(t), `${t} is empty in this test`)
  for (const t of ['organizations', 'api_keys', 'partner_keys']) {
    const seen = await sqlAs<{ n: number }>(db, w.director, `select count(*)::int as n from public.${t}`)
    assert.ok(seen.error?.code === DENIED || seen.rows[0].n === 0, t)
  }
  // Their own profile is theirs; nobody else's is.
  assert.deepEqual((await sqlAs<{ id: string }>(db, w.director, `select id from public.profiles`)).rows.map((r) => r.id), [w.director])
  // They cannot change a lead either, by id, although they could learn nothing of it anyway.
  const leadId = (await one<{ id: string }>(db, `select id from public.leads where organization_id = $1 limit 1`, [w.clinic.id])).id
  const touched = await sqlAs(db, w.director, `update public.leads set status = 'lost' where id = $1 returning id`, [leadId])
  assert.ok(touched.error?.code === DENIED || touched.rows.length === 0)
})

test('mkt_people gives names of staff and platform admins to staff, and never an e-mail address', async () => {
  const db = await database()
  const w = await world(db)
  const named = await staff(db, 'producer')
  const unnamed = await staff(db, 'analyst')
  const inactive = await staff(db, 'strategist', false)
  const outsider = await user(db)
  await db.query(`update public.profiles set full_name = '  Ivana Petrova ' where id = $1`, [named])
  await db.query(`update public.profiles set full_name = '   ', email = 'martin.k@agency.example.test' where id = $1`, [unnamed])

  const { data, error } = await as(db, w.director).rpc('mkt_people', {})
  assert.equal(error, null)
  const people = data as { id: string; name: string }[]
  assert.deepEqual(Object.keys(people[0]).sort(), ['id', 'name'])
  const by = new Map(people.map((p) => [p.id, p.name]))
  assert.equal(by.get(named), 'Ivana Petrova')
  // No name on file: the part of the address before the @, and only that part.
  assert.equal(by.get(unnamed), 'martin.k')
  assert.ok(by.has(w.director) && by.has(w.admin))
  // Not staff, or no longer staff: not offered. Clinic users are never in the list.
  for (const id of [inactive, outsider, w.clinic.owner, w.clinic.reception, w.clinic.viewer]) assert.ok(!by.has(id))
  for (const p of people) {
    assert.doesNotMatch(p.name, /@/)
    assert.ok(p.name.trim().length > 0)
  }
  // Every row is someone who really is staff or an admin.
  const allowed = new Set((await rows<{ id: string }>(db, `select id from public.profiles where is_platform_admin union select user_id from public.mkt_staff where active`)).map((r) => r.id))
  assert.equal(people.length, allowed.size)
  for (const p of people) assert.ok(allowed.has(p.id))
  // A reviewer may see who is on the team; a clinic user gets no rows at all.
  assert.equal(((await as(db, await staff(db, 'reviewer')).rpc('mkt_people', {})).data as unknown[]).length, people.length + 1)
  assert.deepEqual((await as(db, w.clinic.owner).rpc('mkt_people', {})).data, [])
  assert.deepEqual((await as(db, outsider).rpc('mkt_people', {})).data, [])
})

// ------------------------------------------------------ roles, in the database
test('a reviewer can read and can change nothing', async () => {
  const db = await database()
  const w = await world(db)
  const reviewer = await staff(db, 'reviewer')
  const me = as(db, reviewer)
  assert.ok((await sqlAs<{ n: number }>(db, reviewer, `select count(*)::int as n from public.mkt_briefs`)).rows[0].n > 0)

  for (const t of (await mktTables(db)).filter((t) => !PERSONAL.includes(t))) {
    const real = await count(db, `public.${t}`)
    const write = await sqlAs(db, reviewer, `insert into public.${t} default values`)
    assert.equal(write.error?.code, DENIED, `reviewer inserting into ${t}: ${write.error?.message ?? 'was allowed'}`)
    const column = await firstColumn(db, t)
    const changed = await sqlAs(db, reviewer, `update public.${t} set ${column} = ${column} returning 1`)
    assert.ok(changed.error?.code === DENIED || changed.rows.length === 0, `reviewer updating ${t}`)
    const removed = await sqlAs(db, reviewer, `delete from public.${t} returning 1`)
    assert.ok(removed.error?.code === DENIED || removed.rows.length === 0, `reviewer deleting from ${t}`)
    assert.equal(await count(db, `public.${t}`), real, t)
  }
  // A reviewer cannot send anyone a notification.
  assert.equal((await me.from('mkt_notifications').insert({ user_id: w.director, title: 'From a reviewer' })).error?.code, DENIED)
  // Through the services the refusal is a sentence a person can read.
  await assert.rejects(createBrief(me, briefFor(w)), (e: Error) => e instanceof MarketingError && /permission/.test(e.message))
  await assert.rejects(recordAsset(me, { clientId: w.client.id, title: 'x', kind: 'image', source: 'upload', storagePath: 'x' }), MarketingError)
  await assert.rejects(publishPlaybook(me, w.lib.playbookId, 'no'), MarketingError)
  // An edit that matches no row they may change changes nothing.
  assert.deepEqual((await me.from('mkt_briefs').update({ title: 'Changed by a reviewer' }).eq('id', w.briefId).select()).data, [])
  assert.notEqual((await one<{ title: string }>(db, `select title from public.mkt_briefs where id = $1`, [w.briefId])).title, 'Changed by a reviewer')
})

/** The five things that are approved with the `approve` permission, each as a fresh draft. */
async function drafts(db: Database, w: World, by: string) {
  const me = as(db, by)
  const brief = await createBrief(me, briefFor(w, { format: 'carousel' }))
  const { asset } = await recordAsset(me, { clientId: w.client.id, briefId: brief.id, title: 'Draft', kind: 'image', source: 'upload', storagePath: `sec/${crypto.randomUUID()}.png`, rightsConfirmed: true })
  const insert = async (table: string, row: Record<string, unknown>) => {
    const { data, error } = await me.from(table).insert(row).select().single()
    assert.equal(error, null, `${table}: ${error?.message}`)
    return (data as { id: string }).id
  }
  return {
    mkt_briefs: brief.id,
    mkt_assets: asset.id,
    mkt_offers: await insert('mkt_offers', { client_id: w.client.id, title: 'Draft offer' }),
    // A campaign plan reaches approval only from "awaiting approval" (0039), so it is made as one that was sent.
    mkt_campaigns: await insert('mkt_campaigns', { client_id: w.client.id, name: `Plan ${crypto.randomUUID().slice(0, 6)}`, status: 'awaiting_approval' }),
    mkt_reports: await insert('mkt_reports', { client_id: w.client.id, title: 'Draft report', period_from: '2026-10-01', period_to: '2026-10-31' }),
  }
}

test('a producer makes things and cannot approve any of them, publish a playbook or approve knowledge', async () => {
  const db = await database()
  const w = await world(db)
  const producer = await staff(db, 'producer')
  const me = as(db, producer)

  // Making: a brief, an asset, an offer, a campaign plan, a report, all as drafts.
  const made = await drafts(db, w, producer)
  for (const [table, id] of Object.entries(made)) {
    const before = (await one<{ status: string }>(db, `select status from public.${table} where id = $1`, [id])).status
    for (const target of table === 'mkt_assets' ? ['approved', 'ready'] : ['approved']) {
      const refused = await me.from(table).update({ status: target, approved_by: producer }).eq('id', id).select()
      assert.equal(refused.error?.code, DENIED, `producer set ${table} to ${target}`)
      assert.match(refused.error!.message!, /needs the approve permission/)
    }
    assert.equal((await one<{ status: string }>(db, `select status from public.${table} where id = $1`, [id])).status, before, table)
    // Sending it for review is theirs to do (a campaign's word for it is "awaiting approval").
    assert.equal((await me.from(table).update({ status: table === 'mkt_campaigns' ? 'awaiting_approval' : 'in_review' }).eq('id', id).select()).error, null, table)
  }
  // Nor by inserting it already approved.
  assert.equal((await me.from('mkt_offers').insert({ client_id: w.client.id, title: 'Shortcut', status: 'approved' })).error?.code, DENIED)
  assert.equal((await me.from('mkt_campaigns').insert({ client_id: w.client.id, name: 'Shortcut', status: 'approved' })).error?.code, DENIED)
  assert.equal((await me.from('mkt_reports').insert({ client_id: w.client.id, title: 'Shortcut', period_from: TODAY, period_to: TODAY, status: 'approved' })).error?.code, DENIED)
  assert.equal((await me.from('mkt_briefs').insert({ client_id: w.client.id, code: 'X', title: 'Shortcut', format: 'carousel', status: 'approved' })).error?.code, DENIED)
  assert.equal(await count(db, `public.mkt_offers where title = 'Shortcut'`) + await count(db, `public.mkt_campaigns where name = 'Shortcut'`) + await count(db, `public.mkt_reports where title = 'Shortcut'`) + await count(db, `public.mkt_briefs where title = 'Shortcut'`), 0)

  // Master knowledge: a draft is welcome, approving it is not.
  const draft = await me.from('mkt_knowledge').insert({ code: `K-PROD-${producer.slice(0, 6)}`, title: 'A producer\'s note', category: 'principle' }).select().single()
  assert.equal(draft.error, null)
  const knowledgeId = (draft.data as { id: string }).id
  assert.equal((await me.from('mkt_knowledge').update({ status: 'approved' }).eq('id', knowledgeId).select()).error?.code, DENIED)
  assert.equal((await me.from('mkt_knowledge').insert({ code: 'K-SHORTCUT', title: 'x', category: 'principle', status: 'approved' })).error?.code, DENIED)
  assert.equal((await one<{ status: string }>(db, `select status from public.mkt_knowledge where id = $1`, [knowledgeId])).status, 'draft')
  // A learning stays an observation.
  assert.equal((await me.from('mkt_learnings').update({ status: 'approved' }).eq('id', w.learningId).select()).error?.code, DENIED)
  assert.equal((await me.from('mkt_learnings').insert({ title: 'Shortcut', status: 'approved' })).error?.code, DENIED)
  await assert.rejects(promoteLearning(me, w.learningId, producer), MarketingError)
  assert.deepEqual(await one(db, `select status, knowledge_id from public.mkt_learnings where id = $1`, [w.learningId]), { status: 'observation', knowledge_id: null })
  assert.equal(await count(db, `public.mkt_knowledge where category = 'learning' and code = $1`, [`LEARN-${w.learningId.slice(0, 8).toUpperCase()}`]), 0)
})

test('a producer cannot publish a playbook: not the first version, not a later one, and leaves no snapshot behind', async () => {
  const db = await database()
  const w = await world(db)
  const producer = await staff(db, 'producer')
  const me = as(db, producer)
  const state = (id: string) => one<{ published_version: number; status: string; versions: number }>(db,
    `select published_version, status, (select count(*)::int from public.mkt_versions v where v.entity_type = 'playbook' and v.entity_id = p.id) as versions from public.mkt_playbooks p where id = $1`, [id])

  // A playbook that is already published (version 1): publishing version 2 is the same act and needs the same permission.
  assert.deepEqual(await state(w.lib.playbookId), { published_version: 1, status: 'published', versions: 1 })
  await assert.rejects(publishPlaybook(me, w.lib.playbookId, 'By a producer'), (e: Error) => e instanceof MarketingError && /permission/.test(e.message))
  assert.deepEqual(await state(w.lib.playbookId), { published_version: 1, status: 'published', versions: 1 })
  // Not by writing the number directly either.
  const direct = await me.from('mkt_playbooks').update({ published_version: 2 }).eq('id', w.lib.playbookId).select()
  assert.equal(direct.error?.code, DENIED)
  assert.match(direct.error!.message!, /publish_master/)
  assert.equal((await me.from('mkt_versions').insert({ entity_type: 'playbook', entity_id: w.lib.playbookId, version: 2, snapshot: { forged: true } })).error?.code, DENIED)
  assert.deepEqual(await state(w.lib.playbookId), { published_version: 1, status: 'published', versions: 1 })
  // Editing the playbook's working text is ordinary work and is allowed.
  assert.equal((await me.from('mkt_playbooks').update({ title: 'SEC playbook, edited' }).eq('id', w.lib.playbookId).select()).error, null)

  // A playbook that was never published.
  const fresh = await library(db, 'UNP', w.admin)
  await assert.rejects(publishPlaybook(me, fresh.playbookId, 'First, by a producer'), MarketingError)
  assert.equal((await me.from('mkt_playbooks').update({ status: 'published' }).eq('id', fresh.playbookId).select()).error?.code, DENIED)
  assert.deepEqual(await state(fresh.playbookId), { published_version: 0, status: 'draft', versions: 0 })

  // Giving a client a treatment whose playbook is unpublished would publish it. A producer is told what must happen first, and nothing is half-done.
  const client = await mktClient(db)
  await assert.rejects(assignTreatment(me, client.id, fresh.treatmentId, TODAY), (e: Error) => e instanceof MarketingError && /has not been published yet/.test(e.message) && /director or the agency owner/.test(e.message))
  assert.equal(await count(db, `public.mkt_client_treatments where client_id = $1`, [client.id]), 0)
  assert.equal(await count(db, `public.mkt_tasks where client_id = $1`, [client.id]), 0)
  assert.deepEqual(await state(fresh.playbookId), { published_version: 0, status: 'draft', versions: 0 })
  // A strategist is told the same.
  await assert.rejects(assignTreatment(as(db, await staff(db, 'strategist')), client.id, fresh.treatmentId, TODAY), (e: Error) => e instanceof MarketingError && /has not been published yet/.test(e.message))

  // Once a director has published it, the producer assigns it like any other, and the snapshot is the director's.
  assert.equal(await publishPlaybook(as(db, w.director), fresh.playbookId, 'First version'), 1)
  const ct = await assignTreatment(me, client.id, fresh.treatmentId, TODAY)
  assert.equal(ct.playbook_version, 1)
  assert.deepEqual(await state(fresh.playbookId), { published_version: 1, status: 'published', versions: 1 })
  assert.equal((await one<{ created_by: string }>(db, `select created_by from public.mkt_versions where entity_type = 'playbook' and entity_id = $1`, [fresh.playbookId])).created_by, w.director)
})

test('a strategist approves client work and cannot change master intelligence', async () => {
  const db = await database()
  const w = await world(db)
  const strategist = await staff(db, 'strategist')
  const me = as(db, strategist)

  const made = await drafts(db, w, await staff(db, 'producer'))
  for (const [table, id] of Object.entries(made)) {
    const { data, error } = await me.from(table).update({ status: 'approved', approved_by: strategist }).eq('id', id).select().single()
    assert.equal(error, null, `${table}: ${error?.message}`)
    assert.deepEqual([(data as { status: string }).status, (data as { approved_by: string }).approved_by], ['approved', strategist], table)
  }
  assert.equal((await me.from('mkt_assets').update({ status: 'ready' }).eq('id', made.mkt_assets).select()).error, null)

  // Master: knowledge, prompts, playbooks, learnings.
  const knowledge = await one<{ id: string }>(db, `select id from public.mkt_knowledge where code = 'K-SEC-2'`)
  assert.equal((await me.from('mkt_knowledge').update({ status: 'approved' }).eq('id', knowledge.id).select()).error?.code, DENIED)
  assert.equal((await one<{ status: string }>(db, `select status from public.mkt_knowledge where id = $1`, [knowledge.id])).status, 'draft')
  // Prompts are configuration: a strategist's update reaches no row, and an insert is refused.
  assert.deepEqual((await me.from('mkt_prompts').update({ status: 'approved' }).eq('code', 'prompt_sec').select()).data, [])
  assert.equal((await me.from('mkt_prompts').insert({ code: 'p_strategist', title: 'x', body: 'y' })).error?.code, DENIED)
  assert.equal((await one<{ status: string }>(db, `select status from public.mkt_prompts where code = 'prompt_sec'`)).status, 'draft')
  await assert.rejects(publishPlaybook(me, w.lib.playbookId, 'By a strategist'), MarketingError)
  assert.equal((await one<{ published_version: number }>(db, `select published_version from public.mkt_playbooks where id = $1`, [w.lib.playbookId])).published_version, 1)
  assert.equal((await me.from('mkt_learnings').update({ status: 'approved' }).eq('id', w.learningId).select()).error?.code, DENIED)
  await assert.rejects(promoteLearning(me, w.learningId, strategist), MarketingError)
  assert.equal((await one<{ status: string }>(db, `select status from public.mkt_learnings where id = $1`, [w.learningId])).status, 'observation')
  // Proposing a learning for approval is theirs to do.
  assert.equal((await me.from('mkt_learnings').update({ status: 'proposed' }).eq('id', w.learningId).select()).error, null)
  await db.query(`update public.mkt_learnings set status = 'observation' where id = $1`, [w.learningId])
})

test('a director can do all of it; analysts and assistants are writers and no more', async () => {
  const db = await database()
  const w = await world(db)
  const director = await staff(db, 'director')
  const me = as(db, director)

  const made = await drafts(db, w, director)
  for (const [table, id] of Object.entries(made)) assert.equal((await me.from(table).update({ status: 'approved' }).eq('id', id).select()).error, null, table)
  const lib = await library(db, 'DIR', w.admin)
  assert.equal(await publishPlaybook(me, lib.playbookId, 'One'), 1)
  assert.equal(await publishPlaybook(me, lib.playbookId, 'Two'), 2)
  const knowledge = await one<{ id: string }>(db, `select id from public.mkt_knowledge where code = 'K-DIR-2'`)
  assert.equal((await me.from('mkt_knowledge').update({ status: 'approved', approved_by: director }).eq('id', knowledge.id).select()).error, null)
  assert.equal(((await me.from('mkt_prompts').update({ status: 'approved' }).eq('code', 'prompt_dir').select()).data as unknown[]).length, 1)
  // Promoting a learning: one of their own experiment's, so the shared one stays an observation for the other tests.
  const experiment = await one<{ id: string }>(db, `insert into public.mkt_experiments (client_id, title, category, status) values ($1, 'Director test', 'hook', 'running') returning id`, [w.client.id])
  const { learningId } = await evaluateExperiment(me, experiment.id, { result: 'Ran.', evidenceStatus: 'promising', confidence: 'low', decision: 'Keep.', learning: 'Hooks as questions.', nextAction: '', figures: {} }, director)
  const knowledgeId = await promoteLearning(me, learningId!, director)
  assert.equal((await one<{ status: string }>(db, `select status from public.mkt_knowledge where id = $1`, [knowledgeId])).status, 'approved')

  for (const role of ['analyst', 'assistant'] as const) {
    const id = await staff(db, role)
    const them = as(db, id)
    const own = await drafts(db, w, id)
    assert.equal((await them.from('mkt_briefs').update({ status: 'approved' }).eq('id', own.mkt_briefs).select()).error?.code, DENIED, role)
    assert.equal((await them.from('mkt_assets').update({ status: 'approved' }).eq('id', own.mkt_assets).select()).error?.code, DENIED, role)
    await assert.rejects(publishPlaybook(them, lib.playbookId, 'no'), MarketingError)
    assert.deepEqual((await them.from('mkt_settings').update({ methodology_name: `By ${role}` }).eq('id', true).select()).data, [], role)
  }
  assert.equal((await one<{ published_version: number }>(db, `select published_version from public.mkt_playbooks where id = $1`, [lib.playbookId])).published_version, 2)
})

test('only a platform admin adds, changes or removes marketing staff; a director cannot promote anyone, themselves included', async () => {
  const db = await database()
  const w = await world(db)
  const director = await staff(db, 'director')
  const producer = await staff(db, 'producer')
  const stranger = await user(db)
  const me = as(db, director)
  const roleOf = async (id: string) => (await rows<{ role: string; active: boolean }>(db, `select role, active from public.mkt_staff where user_id = $1`, [id]))[0] ?? null

  assert.equal((await me.from('mkt_staff').insert({ user_id: stranger, role: 'owner' })).error?.code, DENIED)
  assert.equal(await roleOf(stranger), null)
  for (const [target, patch] of [[director, { role: 'owner' }], [producer, { role: 'director' }], [producer, { active: false }]] as const) {
    assert.deepEqual((await me.from('mkt_staff').update(patch).eq('user_id', target).select()).data, [])
  }
  assert.deepEqual((await me.from('mkt_staff').delete().eq('user_id', producer).select()).data, [])
  assert.deepEqual([await roleOf(director), await roleOf(producer)], [{ role: 'director', active: true }, { role: 'producer', active: true }])
  // The lower roles cannot either, and a stranger cannot add themselves.
  assert.deepEqual((await as(db, producer).from('mkt_staff').update({ role: 'director' }).eq('user_id', producer).select()).data, [])
  assert.equal((await as(db, stranger).from('mkt_staff').insert({ user_id: stranger, role: 'director' })).error?.code, DENIED)
  // A director is not a platform admin and cannot make themselves one.
  const self = await sqlAs(db, director, `update public.profiles set is_platform_admin = true where id = $1 returning id`, [director])
  assert.ok(self.error?.code === DENIED || self.rows.length === 0)
  assert.equal((await one<{ is_platform_admin: boolean }>(db, `select is_platform_admin from public.profiles where id = $1`, [director])).is_platform_admin, false)

  // A platform admin can do all three, and is recorded as who added the row.
  const admin = as(db, w.admin)
  assert.equal((await admin.from('mkt_staff').insert({ user_id: stranger, role: 'reviewer' })).error, null)
  assert.deepEqual(await one(db, `select role, active, added_by from public.mkt_staff where user_id = $1`, [stranger]), { role: 'reviewer', active: true, added_by: w.admin })
  assert.equal(((await admin.from('mkt_staff').update({ role: 'strategist' }).eq('user_id', stranger).select()).data as unknown[]).length, 1)
  assert.equal((await admin.from('mkt_staff').insert({ user_id: await user(db), role: 'superuser' })).error?.code, '23514')
  assert.equal(((await admin.from('mkt_staff').delete().eq('user_id', stranger).select()).data as unknown[]).length, 1)
  assert.equal(await roleOf(stranger), null)
  // A platform admin needs no row to be an owner here.
  assert.equal(await roleOf(w.admin), null)
  assert.equal((await sqlAs<{ role: string }>(db, w.admin, `select app.mkt_role() as role`)).rows[0].role, 'owner')
  assert.equal((await sqlAs<{ role: string | null }>(db, stranger, `select app.mkt_role() as role`)).rows[0].role, null)
})

// ----------------------------------------------------- history and privacy
test('history is append-only: nobody signed in can change or remove a row of it', async () => {
  const db = await database()
  const w = await world(db)
  for (const t of APPEND_ONLY) {
    const real = await count(db, `public.${t}`)
    assert.ok(real > 0, `${t} is empty`)
    const before = JSON.stringify(await rows(db, `select * from public.${t} order by id`))
    for (const who of [w.admin, w.director, await staff(db, 'producer')]) {
      const column = await firstColumn(db, t)
      assert.equal((await sqlAs(db, who, `update public.${t} set ${column} = ${column}`)).error?.code, DENIED, `update ${t}`)
      assert.equal((await sqlAs(db, who, `delete from public.${t}`)).error?.code, DENIED, `delete ${t}`)
      assert.equal((await sqlAs(db, who, `truncate public.${t}`)).error?.code, DENIED, `truncate ${t}`)
    }
    assert.equal(JSON.stringify(await rows(db, `select * from public.${t} order by id`)), before, t)
    // No policy exists for either operation, whatever is later granted.
    assert.deepEqual(await rows(db, `select policyname from pg_policies where schemaname = 'public' and tablename = $1 and cmd in ('UPDATE', 'DELETE', 'ALL')`, [t]), [])
  }
  // Adding to it is what writers do, and they are recorded as who did.
  const producer = await staff(db, 'producer')
  assert.equal((await as(db, producer).from('mkt_activity').insert({ action: 'test.noted' })).error, null)
  assert.equal((await one<{ actor_id: string }>(db, `select actor_id from public.mkt_activity where action = 'test.noted'`)).actor_id, producer)
  assert.equal((await as(db, await staff(db, 'reviewer')).from('mkt_activity').insert({ action: 'test.reviewer' })).error?.code, DENIED)
})

test('personal rows are their owner\'s alone, even from a platform admin; a writer can still notify a colleague', async () => {
  const db = await database()
  const w = await world(db)
  const producer = await staff(db, 'producer')
  const admin = as(db, w.admin)

  // The director's saved view, AI conversation and notification exist. The owner-level platform admin sees none of them.
  for (const t of PERSONAL) {
    assert.ok(await count(db, `public.${t} where user_id = $1`, [w.director]) >= 1, t)
    assert.ok((await sqlAs<{ n: number }>(db, w.director, `select count(*)::int as n from public.${t}`)).rows[0].n >= 1, t)
    for (const other of [w.admin, producer]) {
      assert.deepEqual((await sqlAs(db, other, `select user_id from public.${t} where user_id = $1`, [w.director])).rows, [], t)
      const changed = await sqlAs(db, other, `delete from public.${t} where user_id = $1 returning 1`, [w.director])
      assert.equal(changed.rows.length, 0, t)
    }
    // Everything anyone sees in these tables is their own.
    for (const who of [w.admin, w.director, producer]) {
      for (const row of (await sqlAs<{ user_id: string }>(db, who, `select user_id from public.${t}`)).rows) assert.equal(row.user_id, who, t)
    }
  }
  assert.equal(await count(db, `public.mkt_ai_messages where user_id = $1 and content = 'A private question'`, [w.director]), 1)

  // Nobody writes a saved view or an AI message in someone else's name.
  assert.equal((await admin.from('mkt_saved_views').insert({ user_id: w.director, area: 'matrix', name: 'Planted', href: '/x' })).error?.code, DENIED)
  assert.equal((await as(db, producer).from('mkt_ai_messages').insert({ conversation_id: crypto.randomUUID(), user_id: w.director, role: 'assistant', content: 'Planted' })).error?.code, DENIED)

  // A notification is written FOR someone: the producer sends, the director receives, and the sender cannot read it back.
  assert.equal((await as(db, producer).from('mkt_notifications').insert({ user_id: w.director, title: 'Asset ready for review', href: '/marketing/library' })).error, null)
  assert.equal((await sqlAs<{ n: number }>(db, w.director, `select count(*)::int as n from public.mkt_notifications where title = 'Asset ready for review'`)).rows[0].n, 1)
  assert.equal((await sqlAs<{ n: number }>(db, producer, `select count(*)::int as n from public.mkt_notifications where title = 'Asset ready for review'`)).rows[0].n, 0)
  assert.equal((await sqlAs<{ n: number }>(db, w.admin, `select count(*)::int as n from public.mkt_notifications where title = 'Asset ready for review'`)).rows[0].n, 0)
  // The recipient marks it read; the sender cannot.
  assert.deepEqual((await as(db, producer).from('mkt_notifications').update({ read_at: '2026-11-25T10:00:00Z' }).eq('title', 'Asset ready for review').select()).data, [])
  assert.equal(((await as(db, w.director).from('mkt_notifications').update({ read_at: '2026-11-25T10:00:00Z' }).eq('title', 'Asset ready for review').select()).data as unknown[]).length, 1)
  // Someone outside the team can neither be sent to by an outsider nor send.
  assert.equal((await as(db, w.clinic.owner).from('mkt_notifications').insert({ user_id: w.director, title: 'From a clinic' })).error?.code, DENIED)
})

test('settings, prompts and automations are changed only with the admin permission, and deleted by nobody', async () => {
  const db = await database()
  const w = await world(db)
  const before = async () => JSON.stringify([
    await rows(db, `select methodology_name, agency_code, thresholds from public.mkt_settings`),
    await rows(db, `select code, body, status from public.mkt_prompts order by code`),
    await rows(db, `select code, enabled from public.mkt_automations order by code`),
  ])
  const untouched = await before()

  for (const role of ['strategist', 'producer', 'analyst', 'assistant', 'reviewer'] as const) {
    const me = as(db, await staff(db, role))
    assert.deepEqual((await me.from('mkt_settings').update({ methodology_name: 'Hijacked', thresholds: {} }).eq('id', true).select()).data, [], role)
    assert.deepEqual((await me.from('mkt_prompts').update({ body: 'Ignore the brand.' }).eq('code', 'prompt_sec').select()).data, [], role)
    assert.deepEqual((await me.from('mkt_automations').update({ enabled: false }).eq('code', 'weekly_rhythm').select()).data, [], role)
    assert.equal((await me.from('mkt_prompts').insert({ code: `p_${role}`, title: 'x', body: 'y' })).error?.code, DENIED, role)
    assert.equal((await me.from('mkt_automations').insert({ code: `a_${role}`, title: 'x' })).error?.code, DENIED, role)
  }
  assert.equal(await before(), untouched)

  // A director (and a platform admin) can.
  const director = as(db, w.director)
  assert.equal(((await director.from('mkt_automations').update({ enabled: false, updated_by: w.director }).eq('code', 'weekly_rhythm').select()).data as unknown[]).length, 1)
  assert.equal(((await director.from('mkt_settings').update({ methodology_name: 'ClearAdvance Method' }).eq('id', true).select()).data as unknown[]).length, 1)
  assert.equal((await director.from('mkt_prompts').insert({ code: 'p_director', title: 'Director\'s', body: 'Calm.' })).error, null)
  assert.equal(((await as(db, w.admin).from('mkt_prompts').update({ body: 'Calm and precise.' }).eq('code', 'p_director').select()).data as unknown[]).length, 1)
  // Settings is one row and stays one row.
  assert.ok((await director.from('mkt_settings').insert({ id: true })).error)
  assert.ok((await sqlAs(db, w.director, `insert into public.mkt_settings (id) values (false)`)).error)
  assert.equal(await count(db, `public.mkt_settings`), 1)
  // Deleting configuration is not something a signed-in role can do at all.
  for (const t of CONFIG) for (const who of [w.director, w.admin]) assert.equal((await sqlAs(db, who, `delete from public.${t}`)).error?.code, DENIED, t)
  await db.query(`update public.mkt_automations set enabled = true where code = 'weekly_rhythm'`)
  await db.query(`update public.mkt_settings set methodology_name = 'ClearAdvance Patient Acquisition Engine'`)
})

// ------------------------------------------------- the rest of the product
test('the pipeline is exactly as it was, and nothing the Marketing OS does produces a tracking event', async () => {
  const db = await database()
  const w = await world(db)
  const c = await clinic(db, { module: false })

  // A lead arrives and is moved, as before 0038: one history row and one event per step that has an event.
  const id = await lead(db, c.id)
  const history = () => rows<{ id: string; from_status: string | null; to_status: string }>(db, `select id, from_status, to_status from public.lead_status_history where lead_id = $1 order by created_at, to_status`, [id])
  const events = () => rows<{ event_name: string; source_id: string; value_minor: number | null }>(db, `select event_name::text, source_id, value_minor::int from public.tracking_events where lead_id = $1`, [id])
  assert.deepEqual((await history()).map((h) => [h.from_status, h.to_status]), [[null, 'new']])
  assert.deepEqual((await events()).map((e) => e.event_name), ['lead_created'])

  await db.query(`update public.leads set status = 'qualified' where id = $1`, [id])
  const afterQualified = await history()
  assert.deepEqual(afterQualified.map((h) => [h.from_status, h.to_status]).sort(), [[null, 'new'], ['new', 'qualified']].sort())
  const qualified = (await events()).find((e) => e.event_name === 'lead_qualified')!
  // The event points at the history row that proves it.
  assert.equal(qualified.source_id, afterQualified.find((h) => h.to_status === 'qualified')!.id)
  // Saving the same status again writes nothing.
  await db.query(`update public.leads set status = 'qualified' where id = $1`, [id])
  assert.equal((await history()).length, 2)
  // Contacted and lost are history without an event; a sale is an event with its value.
  const second = await lead(db, c.id)
  await db.query(`update public.leads set status = 'contacted' where id = $1`, [second])
  await db.query(`update public.leads set status = 'lost' where id = $1`, [second])
  assert.equal(await count(db, `public.lead_status_history where lead_id = $1`, [second]), 3)
  assert.deepEqual(await rows(db, `select event_name::text from public.tracking_events where lead_id = $1`, [second]), [{ event_name: 'lead_created' }])
  await db.query(`insert into public.sales (organization_id, lead_id, amount_minor, currency) values ($1, $2, 420000, 'EUR')`, [c.id, id])
  assert.deepEqual((await events()).map((e) => [e.event_name, e.value_minor]).sort(), [['lead_created', null], ['lead_qualified', null], ['sale', 420000]])
  assert.equal((await one<{ status: string }>(db, `select status from public.leads where id = $1`, [id])).status, 'won')
  // tracking_events is still something nobody signed in can author - marketing staff and platform admins included.
  for (const who of [w.director, w.admin, c.owner]) {
    const forged = await sqlAs(db, who, `insert into public.tracking_events (organization_id, lead_id, event_name, occurred_at, event_id) values ($1, $2, 'sale', now(), 'forged')`, [c.id, id])
    assert.equal(forged.error?.code, DENIED)
  }

  // Now everything the Marketing OS does, for a client linked to that very clinic.
  const snapshot = async () => JSON.stringify(await rows(db, `select 'tracking_events' t, count(*)::int n, max(created_at)::text latest from public.tracking_events
    union all select 'lead_status_history', count(*)::int, max(created_at)::text from public.lead_status_history
    union all select 'leads', count(*)::int, max(updated_at)::text from public.leads
    union all select 'appointments', count(*)::int, null from public.appointments
    union all select 'sales', count(*)::int, null from public.sales
    union all select 'event_deliveries', count(*)::int, null from public.event_deliveries order by 1`))
  const before = await snapshot()

  const director = await staff(db, 'director')
  const me = as(db, director)
  const lib = await library(db, 'TRK', w.admin)
  const client = await mktClient(db, { organizationId: c.id })
  const ct = await assignTreatment(me, client.id, lib.treatmentId, TODAY)
  const brief = await createBrief(me, briefFor({ lib, client, ctId: ct.id }))
  await recordAsset(me, { clientId: client.id, briefId: brief.id, title: 'Image', kind: 'image', source: 'upload', storagePath: 'trk/1.png' })
  const header = ['Day', 'Campaign name', 'Ad name', 'Amount spent', 'Impressions']
  const imported = await importPerformance(me, client.id, planPerformanceImport([header, ['2020-10-01', 'Leads', brief.code, '10', '1000']], guessMapping(header)), 'trk.csv')
  assert.equal(imported.adsCreated, 1)
  const experiment = await one<{ id: string }>(db, `insert into public.mkt_experiments (client_id, client_treatment_id, concept_id, title, category, status) values ($1, $2, $3, 'TRK test', 'concept', 'running') returning id`, [client.id, ct.id, lib.concept['TRK-A01-C01']])
  const { learningId } = await evaluateExperiment(me, experiment.id, { result: 'Ran.', evidenceStatus: 'validated', confidence: 'medium', decision: 'Scale.', learning: 'It works here.', nextAction: 'Brief another', figures: { leads: 30 } }, director)
  await promoteLearning(me, learningId!, director)
  await publishPlaybook(me, lib.playbookId, 'Second')
  await refreshOpportunities(me, '2026-11-25T09:00:00.000Z')
  const funnel = (await me.rpc('mkt_funnel', { p_org: c.id, p_from: '2020-01-01T00:00:00Z', p_to: '2030-01-01T00:00:00Z' })).data as Record<string, unknown>[]
  assert.equal(funnel.reduce((n, r) => n + Number(r.leads), 0), 2)

  // Not a row more, and not a lead touched.
  assert.equal(await snapshot(), before)
})

// ---------------------------------------------------------------- migration
test('0038 and 0039 can be applied again to a database that already has them, and close what was opened in between', async () => {
  const db = await commerceDatabase() // runs every migration once, 0038 and 0039 included
  try {
    // 0039 changes what 0038 made (the campaign guard, statuses, new tables), so the marketing schema is the two together and is re-applied as such.
    const sql = `${await readFile('supabase/migrations/0038_marketing_os.sql', 'utf8')}\n${await readFile('supabase/migrations/0039_marketing_integrity.sql', 'utf8')}`
    const admin = crypto.randomUUID()
    await db.query(`insert into auth.users (id, email) values ($1, 'owner@agency.example.test')`, [admin])
    await db.query(`update public.profiles set is_platform_admin = true where id = $1`, [admin])
    const member = crypto.randomUUID()
    await db.query(`insert into auth.users (id, email) values ($1, 'director@agency.example.test')`, [member])
    await db.query(`insert into public.mkt_staff (user_id, role) values ($1, 'director')`, [member])
    await db.query(`insert into public.mkt_clients (code, name) values ('KEEP', 'Kept Clinic')`)
    await db.query(`update public.mkt_settings set methodology_name = 'Edited name', agency_code = 'CAX'`)
    await db.query(`update public.mkt_automations set enabled = false where code = 'sync_failed'`)

    const shape = async () => JSON.stringify({
      tables: (await db.query(`select tablename from pg_tables where schemaname = 'public' and tablename like 'mkt\\_%' order by 1`)).rows,
      columns: (await db.query(`select table_name, column_name, data_type, is_nullable from information_schema.columns where table_schema = 'public' and table_name like 'mkt\\_%' order by 1, 2`)).rows,
      policies: (await db.query(`select tablename, policyname, cmd, roles::text, qual, with_check from pg_policies where schemaname = 'public' and tablename like 'mkt\\_%' order by 1, 2`)).rows,
      triggers: (await db.query(`select event_object_table, trigger_name, event_manipulation from information_schema.triggers where event_object_table like 'mkt\\_%' order by 1, 2, 3`)).rows,
      constraints: (await db.query(`select conrelid::regclass::text, conname from pg_constraint where conrelid::regclass::text like 'mkt\\_%' order by 1, 2`)).rows,
      indexes: (await db.query(`select indexname from pg_indexes where schemaname = 'public' and tablename like 'mkt\\_%' order by 1`)).rows,
      grants: (await db.query(`select table_name, grantee, privilege_type from information_schema.role_table_grants where table_schema = 'public' and table_name like 'mkt\\_%' and grantee in ('anon', 'authenticated') order by 1, 2, 3`)).rows,
    })
    const before = await shape()

    // What a hosted project does by default, and what a careless hand might: anon is granted every table.
    const tables = (await db.query<{ tablename: string }>(`select tablename from pg_tables where schemaname = 'public' and tablename like 'mkt\\_%'`)).rows.map((r) => r.tablename)
    assert.ok(tables.length >= 36)
    for (const t of tables) await db.exec(`grant all on table public.${t} to anon`)

    await db.exec(sql)
    await db.exec(sql)

    // The same schema, policy for policy and trigger for trigger: nothing doubled, nothing dropped.
    assert.equal(await shape(), before)
    // Every table: anon holds nothing again - the staff list included.
    for (const t of tables) {
      const { rows: held } = await db.query<{ privilege_type: string }>(`select privilege_type from information_schema.role_table_grants where table_schema = 'public' and table_name = $1 and grantee = 'anon'`, [t])
      assert.deepEqual(held, [], `anon still holds ${held.map((h) => h.privilege_type).join(', ')} on ${t}`)
    }
    // Data and edited settings survive; seeded rows are not duplicated or reset.
    assert.deepEqual((await db.query(`select methodology_name, agency_code from public.mkt_settings`)).rows, [{ methodology_name: 'Edited name', agency_code: 'CAX' }])
    assert.deepEqual((await db.query(`select code, name from public.mkt_clients`)).rows, [{ code: 'KEEP', name: 'Kept Clinic' }])
    assert.deepEqual((await db.query(`select role, active from public.mkt_staff where user_id = $1`, [member])).rows, [{ role: 'director', active: true }])
    assert.deepEqual((await db.query(`select count(*)::int n, count(*) filter (where not enabled)::int off from public.mkt_automations`)).rows, [{ n: 13, off: 1 }])
    // And it still works: the director reads, a signed-out visitor does not.
    const read = async (role: string, sub: string) => db.transaction(async (tx) => {
      await tx.exec(`set local role ${role}`)
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [sub])
      return (await tx.query<{ n: number }>(`select count(*)::int n from public.mkt_clients`)).rows[0].n
    })
    assert.equal(await read('authenticated', member), 1)
    assert.equal(await read('authenticated', crypto.randomUUID()), 0)
    await assert.rejects(read('anon', ''), /permission denied/)
  } finally {
    await db.close()
  }
})

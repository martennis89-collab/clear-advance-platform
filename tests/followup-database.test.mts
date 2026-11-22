import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { addressHash } from '../lib/followups/store.ts'
import { at, attended, book, clinic, database, lead, rows, user } from './followup-harness.mts'

/**
 * Follow-up tables (migrations 0034 and 0035), asked the questions a page
 * cannot be trusted with: can one clinic see or write another's rows, can a
 * receptionist publish wording or switch sending on, can anyone rewrite what
 * was published or sent, and does a person's data go when they are erased.
 *
 * Every statement after `as(...)` runs as the `authenticated` role with that
 * user's id, so the answers come from the policies, not from this file.
 */

type Database = Awaited<ReturnType<typeof database>>

const as = async (db: Database, userId: string) => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${userId}', false); set role authenticated;`)
}
const root = async (db: Database) => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`)
}

const TENANT_TABLES = [
  'followup_settings', 'lead_followups', 'followup_events', 'followup_consents', 'followup_suppressions', 'followup_tasks',
  'followup_templates', 'followup_template_versions', 'followup_sequences', 'followup_sequence_versions',
  'followup_enrolments', 'followup_actions', 'followup_messages', 'followup_message_events', 'followup_inbound',
]

/** One row in every follow-up table of a clinic, written as the server would. */
async function fill(db: Database, org: string, leadId: string) {
  const q = async (sql: string, args: unknown[] = []) => (await db.query<{ id: string }>(sql, args)).rows[0]?.id
  await q(`insert into lead_followups (organization_id, lead_id, last_stage) values ($1, $2, 'new_enquiry')`, [org, leadId])
  await q(`insert into followup_events (organization_id, lead_id, kind, source) values ($1, $2, 'tracked', 'system')`, [org, leadId])
  await q(`insert into followup_consents (organization_id, lead_id, purpose, granted, basis, source) values ($1, $2, 'follow_up', true, 'agreed at the consultation', 'system')`, [org, leadId])
  await q(`insert into followup_suppressions (organization_id, address_hash, reason, lead_id) values ($1, $2, 'opt_out', $3)`, [org, addressHash(`gone-${leadId}@example.test`), leadId])
  await q(`insert into followup_tasks (organization_id, lead_id, kind, title, due_on) values ($1, $2, 'callback', 'Обаждане', '2026-11-24')`, [org, leadId])
  const template = await q(`insert into followup_templates (organization_id, key, name, purpose) values ($1, 'checkin', 'Проверка', 'follow_up') returning id`, [org])
  const version = await q(`insert into followup_template_versions (organization_id, template_id, number, subject, body, status) values ($1, $2, 1, 'Тема', 'Текст на съобщението, достатъчно дълъг.', 'published') returning id`, [org, template])
  await q(`update followup_templates set published_version_id = $2 where id = $1`, [template, version])
  const sequence = await q(`insert into followup_sequences (organization_id, key, name, purpose, trigger) values ($1, 'pending', 'Обмисля', 'follow_up', 'decision_pending') returning id`, [org])
  const sequenceVersion = await q(`insert into followup_sequence_versions (organization_id, sequence_id, number, steps) values ($1, $2, 1, '{"steps":[]}') returning id`, [org, sequence])
  const enrolment = await q(`insert into followup_enrolments (organization_id, lead_id, sequence_id, version_id, entry_key, anchor_at) values ($1, $2, $3, $4, $5, now()) returning id`, [org, leadId, sequence, sequenceVersion, `k:${leadId}`])
  const action = await q(`insert into followup_actions (organization_id, enrolment_id, lead_id, step_index, kind, template_version_id, due_at, idem_key) values ($1, $2, $3, 0, 'send', $4, now(), $5) returning id`, [org, enrolment, leadId, version, `a:${leadId}`])
  const message = await q(
    `insert into followup_messages (organization_id, lead_id, action_id, purpose, template_version_id, to_address, from_address, subject, body_html, body_text, render_hash, provider, provider_id, idem_key)
     values ($1, $2, $3, 'follow_up', $4, 'patient@example.test', 'clinic@example.test', 'Тема', '<p>x</p>', 'x', 'abcd1234', 'fake', $5, $5) returning id`,
    [org, leadId, action, version, `m:${leadId}`],
  )
  await q(`insert into followup_message_events (organization_id, message_id, kind, provider_event_id) values ($1, $2, 'delivered', $3)`, [org, message, `e:${leadId}`])
  await q(`insert into followup_inbound (organization_id, lead_id) values ($1, $2)`, [org, leadId])
  return { template, version, sequence, sequenceVersion, enrolment, action, message }
}

const count = async (db: Database, table: string, org: string) =>
  (await rows<{ n: number }>(db, `select count(*)::int as n from ${table} where organization_id = $1`, [org]))[0].n

test('every follow-up table has row level security on, and nothing is granted to anon', async () => {
  const db = await database()
  await root(db)
  const tables = [...TENANT_TABLES, 'followup_global']
  const secured = await rows<{ relname: string; relrowsecurity: boolean }>(
    db,
    `select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relname = any($1)`,
    [tables],
  )
  assert.equal(secured.length, tables.length)
  for (const t of secured) assert.equal(t.relrowsecurity, true, `${t.relname} has RLS enabled`)

  const anon = await rows(db, `select table_name from information_schema.role_table_grants where grantee = 'anon' and (table_name like 'followup%' or table_name = 'lead_followups')`)
  assert.deepEqual(anon, [])
  // The outbox can only be claimed by the server.
  const claim = await rows<{ can: boolean }>(db, `select has_function_privilege('authenticated', 'public.claim_followup_actions(timestamptz, integer)', 'execute') as can`)
  assert.equal(claim[0].can, false)
})

test('a clinic sees its own follow-up rows and none of another clinic’s, in every table and in the view', async () => {
  const db = await database()
  await root(db)
  const a = await clinic(db)
  const b = await clinic(db)
  await fill(db, a.id, await lead(db, a.id))
  await fill(db, b.id, await lead(db, b.id))

  for (const who of [a.owner, a.reception, a.viewer]) {
    await as(db, who)
    for (const table of TENANT_TABLES) {
      assert.ok((await count(db, table, a.id)) >= 1, `${table}: own rows are readable`)
      assert.equal(await count(db, table, b.id), 0, `${table}: another clinic's rows are invisible`)
    }
    const seen = await rows<{ organization_id: string }>(db, `select distinct organization_id from followup_lead_state`)
    assert.deepEqual(seen.map((r) => r.organization_id), [a.id], 'the view applies the caller’s RLS')
  }

  // Someone who belongs to no clinic sees nothing at all.
  await as(db, await (async () => { await root(db); return user(db) })())
  for (const table of TENANT_TABLES) assert.equal((await rows<{ n: number }>(db, `select count(*)::int as n from ${table}`))[0].n, 0, table)
  assert.equal((await rows(db, `select 1 from followup_lead_state`)).length, 0)
  await root(db)
})

test('a clinic cannot write into another clinic, by naming it or by borrowing its lead', async () => {
  const db = await database()
  await root(db)
  const a = await clinic(db)
  const b = await clinic(db)
  const leadA = await lead(db, a.id)
  const leadB = await lead(db, b.id)
  const theirs = await fill(db, b.id, leadB)

  await as(db, a.owner)
  // Naming the other organisation: refused by the policy.
  await assert.rejects(db.query(`insert into lead_followups (organization_id, lead_id) values ($1, $2)`, [b.id, leadB]))
  await assert.rejects(db.query(`insert into followup_tasks (organization_id, lead_id, kind, title, due_on) values ($1, $2, 'callback', 'Обаждане', '2026-11-24')`, [b.id, leadB]))
  await assert.rejects(db.query(`insert into followup_consents (organization_id, lead_id, purpose, granted, basis, recorded_by) values ($1, $2, 'marketing', true, 'made up', $3)`, [b.id, leadB, a.owner]))
  // Own organisation, the other clinic's lead: refused by the composite key.
  await assert.rejects(db.query(`insert into lead_followups (organization_id, lead_id) values ($1, $2)`, [a.id, leadB]))
  await assert.rejects(db.query(`insert into followup_tasks (organization_id, lead_id, kind, title, due_on) values ($1, $2, 'callback', 'Обаждане', '2026-11-24')`, [a.id, leadB]))
  // Own enrolment pointing at the other clinic's sequence: refused the same way.
  await assert.rejects(db.query(`insert into followup_enrolments (organization_id, lead_id, sequence_id, version_id, entry_key, anchor_at) values ($1, $2, $3, $4, 'x', now())`, [a.id, leadA, theirs.sequence, theirs.sequenceVersion]))
  // Updates and guesses at ids simply match nothing.
  await db.query(`update followup_tasks set status = 'dismissed' where organization_id = $1`, [b.id])
  await db.query(`update followup_templates set status = 'disabled' where id = $1`, [theirs.template])
  await db.query(`update followup_settings set paused = true where organization_id = $1`, [b.id])

  await root(db)
  assert.equal((await rows(db, `select 1 from followup_tasks where organization_id = $1 and status = 'open'`, [b.id])).length, 1)
  assert.equal((await rows(db, `select 1 from followup_templates where id = $1 and status = 'active'`, [theirs.template])).length, 1)
  assert.equal((await rows(db, `select 1 from followup_settings where organization_id = $1 and paused`, [b.id])).length, 0)
})

test('a viewer reads and cannot write; a receptionist records but cannot publish or switch anything on', async () => {
  const db = await database()
  await root(db)
  const a = await clinic(db, { module: true, sending: false })
  const leadA = await lead(db, a.id)
  const made = await fill(db, a.id, leadA)

  await as(db, a.viewer)
  await assert.rejects(db.query(`insert into followup_tasks (organization_id, lead_id, kind, title, due_on) values ($1, $2, 'callback', 'Обаждане', '2026-11-24')`, [a.id, leadA]))
  await db.query(`update lead_followups set do_not_contact = true where organization_id = $1`, [a.id])
  await root(db)
  assert.equal((await rows(db, `select 1 from lead_followups where organization_id = $1 and do_not_contact`, [a.id])).length, 0)

  await as(db, a.reception)
  // Day-to-day work is allowed.
  await db.query(`insert into followup_tasks (organization_id, lead_id, kind, title, due_on) values ($1, $2, 'callback', 'Второ обаждане', '2026-11-25')`, [a.id, leadA])
  await db.query(`insert into followup_template_versions (organization_id, template_id, number, subject, body) values ($1, $2, 2, 'Чернова', 'Чернова на съобщение, достатъчно дълга.')`, [a.id, made.template])
  // Publishing wording, switching a sequence on, and the clinic's settings are not.
  await assert.rejects(db.query(`update followup_template_versions set status = 'published' where template_id = $1 and number = 2`, [made.template]), /only an owner/)
  await assert.rejects(db.query(`insert into followup_template_versions (organization_id, template_id, number, subject, body, status) values ($1, $2, 3, 'Тема', 'Текст на съобщението, достатъчно дълъг.', 'published')`, [a.id, made.template]), /only an owner/)
  await assert.rejects(db.query(`update followup_sequences set status = 'live', live_version_id = $2 where id = $1`, [made.sequence, made.sequenceVersion]), /only an owner/)
  await assert.rejects(db.query(`update followup_templates set status = 'disabled' where id = $1`, [made.template]), /only an owner/)
  await db.query(`update followup_settings set paused = true where organization_id = $1`, [a.id])
  // A message addressed to a patient cannot be authored by hand, only a test to nobody.
  await assert.rejects(db.query(
    `insert into followup_messages (organization_id, lead_id, purpose, to_address, from_address, subject, body_html, body_text, render_hash, provider, idem_key, sent_by)
     values ($1, $2, 'service', 'patient@example.test', 'x@example.test', 's', 'h', 't', 'abcd1234', 'fake', 'hand', $3)`, [a.id, leadA, a.reception]))
  await assert.rejects(db.query(`insert into followup_message_events (organization_id, message_id, kind, provider_event_id) values ($1, $2, 'bounced', 'forged')`, [a.id, made.message]))
  await root(db)
  assert.equal((await rows(db, `select 1 from followup_settings where organization_id = $1 and paused`, [a.id])).length, 0, 'settings belong to an owner')
})

test('an owner may pause and approve, but only a platform admin switches the module or sending on', async () => {
  const db = await database()
  await root(db)
  const a = await clinic(db, { module: true, sending: false })
  const admin = await user(db, true)
  const fresh = await clinic(db, { module: false })

  await as(db, a.owner)
  await db.query(`update followup_settings set paused = true, quiet_from = 1260, purposes_approved = '{"service": true}' where organization_id = $1`, [a.id])
  await assert.rejects(db.query(`update followup_settings set sending_enabled = true where organization_id = $1`, [a.id]), /only a platform admin/)
  await assert.rejects(db.query(`update followup_settings set enabled = false where organization_id = $1`, [a.id]), /only a platform admin/)
  // A clinic cannot give itself the module, or un-pause the whole platform.
  await as(db, fresh.owner)
  await assert.rejects(db.query(`insert into followup_settings (organization_id, enabled) values ($1, true)`, [fresh.id]))
  await db.query(`update followup_global set sending_paused = false`)
  await root(db)
  assert.equal((await rows<{ sending_paused: boolean }>(db, `select sending_paused from followup_global`))[0].sending_paused, true, 'paused is the default and a clinic cannot change it')

  await as(db, admin)
  await db.query(`update followup_settings set sending_enabled = true where organization_id = $1`, [a.id])
  await db.query(`insert into followup_settings (organization_id, enabled, enabled_at) values ($1, true, now())`, [fresh.id])
  await root(db)
  const settings = (await rows<{ paused: boolean; sending_enabled: boolean; quiet_from: number }>(db, `select paused, sending_enabled, quiet_from from followup_settings where organization_id = $1`, [a.id]))[0]
  assert.deepEqual(settings, { paused: true, sending_enabled: true, quiet_from: 1260 })
})

test('published wording, sent messages and history cannot be rewritten by anyone signed in', async () => {
  const db = await database()
  await root(db)
  const a = await clinic(db)
  const made = await fill(db, a.id, await lead(db, a.id))

  await as(db, a.owner)
  await assert.rejects(db.query(`update followup_template_versions set body = 'Друг текст, написан след публикуването.' where id = $1`, [made.version]), /published version cannot be changed/)
  await assert.rejects(db.query(`update followup_messages set subject = 'changed' where id = $1`, [made.message]))
  await assert.rejects(db.query(`delete from followup_messages where id = $1`, [made.message]))
  await assert.rejects(db.query(`update followup_events set kind = 'rewritten' where organization_id = $1`, [a.id]))
  await assert.rejects(db.query(`delete from followup_events where organization_id = $1`, [a.id]))
  await assert.rejects(db.query(`update followup_consents set granted = false where organization_id = $1`, [a.id]))
  await assert.rejects(db.query(`delete from followup_suppressions where organization_id = $1`, [a.id]))
  // Retiring a published version when a newer one replaces it is the one change allowed.
  await db.query(`update followup_template_versions set status = 'retired' where id = $1`, [made.version])
  // History is signed by the person who wrote it, as staff: nobody writes an entry as the system.
  await assert.rejects(db.query(`insert into followup_events (organization_id, lead_id, kind, source) select organization_id, lead_id, 'forged', 'system' from lead_followups where organization_id = $1`, [a.id]))
  await assert.rejects(db.query(`insert into followup_events (organization_id, lead_id, kind, actor_user_id) select organization_id, lead_id, 'forged', $2 from lead_followups where organization_id = $1`, [a.id, a.reception]))
  await root(db)
})

test('the view derives the stage from the pipeline and the follow-up row, and a missing start date is never “not started”', async () => {
  const db = await database()
  await root(db)
  const a = await clinic(db)
  const stage = async (leadId: string) => (await rows<{ stage: string }>(db, `select stage from followup_lead_state where lead_id = $1`, [leadId]))[0].stage

  const l = await lead(db, a.id)
  assert.equal(await stage(l), 'new_enquiry')
  await db.query(`update leads set status = 'qualified' where id = $1`, [l])
  assert.equal(await stage(l), 'contacted')
  const appointment = await book(db, a.id, l, at(2))
  assert.equal(await stage(l), 'consultation_booked')
  await db.query(`update appointments set status = 'no_show' where id = $1`, [appointment])
  assert.equal(await stage(l), 'consultation_no_show')
  await db.query(`update appointments set status = 'cancelled' where id = $1`, [appointment])
  assert.equal(await stage(l), 'consultation_cancelled')
  await attended(db, a.id, l)
  assert.equal(await stage(l), 'consultation_attended')

  await db.query(`insert into lead_followups (organization_id, lead_id, post_stage, reason) values ($1, $2, 'decision_pending', 'finance')`, [a.id, l])
  assert.equal(await stage(l), 'decision_pending')
  await db.query(`update lead_followups set accepted_on = '2026-11-20' where lead_id = $1`, [l])
  assert.equal(await stage(l), 'treatment_accepted', 'accepted with no start date stays "accepted", not "not started"')
  await db.query(`update lead_followups set started_on = '2026-11-22' where lead_id = $1`, [l])
  assert.equal(await stage(l), 'treatment_started')

  // The pipeline wins where it knows better: a recorded sale is an acceptance,
  // and Lost closes the lead whatever the follow-up row says.
  const sold = await lead(db, a.id)
  await attended(db, a.id, sold)
  await db.query(`insert into sales (organization_id, lead_id, amount_minor, currency) values ($1, $2, 400000, 'EUR')`, [a.id, sold])
  assert.equal(await stage(sold), 'treatment_accepted')
  await db.query(`update leads set status = 'lost' where id = $1`, [l])
  assert.equal(await stage(l), 'closed_not_proceeding')
})

test('erasing a person removes their follow-up data and keeps only an unreadable do-not-send entry', async () => {
  const db = await database()
  await root(db)
  const a = await clinic(db)
  const gone = await lead(db, a.id)
  const stays = await lead(db, a.id)
  await fill(db, a.id, gone)
  await db.query(`insert into lead_followups (organization_id, lead_id) values ($1, $2)`, [a.id, stays])

  await db.query(`select public.erase_lead($1, $2)`, [gone, a.id])

  for (const table of ['lead_followups', 'followup_events', 'followup_consents', 'followup_tasks', 'followup_enrolments', 'followup_actions', 'followup_messages', 'followup_message_events', 'followup_inbound']) {
    const left = await rows<{ n: number }>(db, `select count(*)::int as n from ${table} where organization_id = $1`, [a.id])
    assert.equal(left[0].n, table === 'lead_followups' ? 1 : 0, `${table} went with the lead`)
  }
  // So that someone who opted out stays opted out if they enquire again: the
  // hash survives, with nothing that says whose it was.
  const kept = await rows<{ lead_id: string | null; address_hash: string }>(db, `select lead_id, address_hash from followup_suppressions where organization_id = $1`, [a.id])
  assert.equal(kept.length, 1)
  assert.equal(kept[0].lead_id, null)
  assert.match(kept[0].address_hash, /^[0-9a-f]{64}$/)
})

test('deleting a client removes every follow-up row it owned and nothing of anyone else’s', async () => {
  const db = await database()
  await root(db)
  const leaving = await clinic(db)
  const staying = await clinic(db)
  await fill(db, leaving.id, await lead(db, leaving.id))
  await fill(db, staying.id, await lead(db, staying.id))
  const admin = await user(db, true)

  await db.exec(`select set_config('request.jwt.claim.sub', '${admin}', false)`)
  await db.query(`select * from public.delete_client($1, $2)`, [leaving.id, leaving.slug])
  await root(db)

  for (const table of TENANT_TABLES) {
    assert.equal(await count(db, table, leaving.id), 0, `${table}: nothing left of the deleted client`)
    assert.ok((await count(db, table, staying.id)) >= 1, `${table}: the other client is untouched`)
  }
})

test('0034 and 0035 can be applied again to a database that already has them', async () => {
  const db = await database()
  await root(db)
  const a = await clinic(db)
  await fill(db, a.id, await lead(db, a.id))
  const before = (await rows<{ n: number }>(db, `select count(*)::int as n from pg_policies where tablename like 'followup%' or tablename = 'lead_followups'`))[0].n

  await db.exec(await readFile('supabase/migrations/0034_followup_state.sql', 'utf8'))
  await db.exec(await readFile('supabase/migrations/0035_followup_messaging.sql', 'utf8'))

  const after = (await rows<{ n: number }>(db, `select count(*)::int as n from pg_policies where tablename like 'followup%' or tablename = 'lead_followups'`))[0].n
  assert.equal(after, before)
  assert.equal((await rows<{ n: number }>(db, `select count(*)::int as n from followup_global`))[0].n, 1)
  assert.equal(await count(db, 'followup_messages', a.id), 1, 'data survives a second run')
})

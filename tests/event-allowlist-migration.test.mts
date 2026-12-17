import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { applyMigration, commerceDatabase, databaseClient } from './commerce-test-db.mts'
import { encryptSecret } from '../lib/crypto.ts'
import { dispatchDueEvents } from '../lib/delivery/dispatch.ts'

/**
 * Migration 0048 applied on top of a database that already has live integrations.
 * The fresh-database tests cannot show this: here existing rows must come through
 * as legacy (NULL), keep sending exactly what they sent, and nothing may be switched
 * on or off by the migration itself. A row created afterwards fails closed.
 */
test('0048 leaves existing integrations legacy and unchanged, and new ones fail closed', async () => {
  const db = await commerceDatabase({ before: '0048' })
  process.env.CREDENTIAL_ENCRYPTION_KEY = 'd'.repeat(64)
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
    const q = async (sql: string, values: unknown[] = []) => (await db.query<Record<string, any>>(sql, values)).rows
    const mk = async (slug: string, enabled: boolean, testMode: boolean) => {
      const [org] = await q(
        `insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country)
         values ($1,$1,'dental','EUR','Europe/Sofia','lead_generation','bg','BG') returning id`, [slug])
      await q(`insert into integrations(organization_id,provider,meta_pixel_id,meta_capi_token_encrypted,enabled,test_mode)
        values ($1,'meta_capi','123456',$2,$3,$4)`, [org.id, encryptSecret('t'), enabled, testMode])
      const [lead] = await q(
        `insert into leads(organization_id,name,phone_e164,email,consent_privacy,consent_marketing,event_id)
         values ($1,'Synthetic Patient','+359888112233','synthetic@example.test',true,true,$2) returning id`, [org.id, `evt-${slug}`])
      return { org: org.id as string, lead: lead.id as string }
    }
    const live = await mk('live-clinic', true, false)
    const paused = await mk('paused-clinic', false, true)
    const before = await q(`select organization_id, enabled, test_mode, meta_pixel_id from integrations order by organization_id`)

    await applyMigration(db, '0048_meta_event_allowlist.sql')

    const after = await q(`select organization_id, enabled, test_mode, meta_pixel_id, approved_events, event_policy_approved_by, event_policy_approved_at from integrations order by organization_id`)
    assert.deepEqual(after.map(({ organization_id, enabled, test_mode, meta_pixel_id }) => ({ organization_id, enabled, test_mode, meta_pixel_id })), before, 'enabled, test mode and destination are untouched')
    for (const row of after) {
      assert.equal(row.approved_events, null, 'existing rows are legacy, not approved and not blocked')
      assert.equal(row.event_policy_approved_by, null)
      assert.equal(row.event_policy_approved_at, null)
    }

    // The live legacy clinic still sends everything, amount included.
    await db.query(`update leads set status = 'qualified' where id = '${live.lead}'`)
    await db.query(`insert into sales(organization_id,lead_id,amount_minor,currency) values ('${live.org}','${live.lead}',55000,'EUR')`)
    await dispatchDueEvents(50, databaseClient(db))
    const names = received.map((body: any) => body.data[0].event_name).sort()
    assert.deepEqual(names, ['Lead', 'Purchase', 'QualifiedLead'])
    assert.equal(received.find((body: any) => body.data[0].event_name === 'Purchase').data[0].custom_data.value, 550)
    assert.ok(paused.org)

    // A row created after the migration fails closed.
    const fresh = await mk('new-clinic', true, true)
    await dispatchDueEvents(50, databaseClient(db))
    assert.equal(received.length, 3, 'the new clinic sent nothing')
    assert.deepEqual((await q(`select approved_events from integrations where organization_id = $1`, [fresh.org]))[0].approved_events, [])
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await db.close()
  }
})

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { commerceDatabase, databaseClient } from './commerce-test-db.mts'
import { encryptSecret } from '../lib/crypto.ts'
import { dispatchDueEvents } from '../lib/delivery/dispatch.ts'

// Ported from #24: the same guarantee as the unit tests in meta/payload, but
// proved on the whole request Meta receives, through the real dispatcher.
const LEAKY = 'https://user:pw@clinic.example/implant-zapis?utm_campaign=implant-promo&fbclid=IwAR-x&email=a%40b.bg#form'

test('end to end: a lead stored with a leaky URL reaches Meta with scheme and host only', async () => {
  const bodies: string[] = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => { bodies.push(raw); res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"events_received":1}') })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  process.env.META_GRAPH_BASE = `http://127.0.0.1:${(server.address() as any).port}`
  process.env.CREDENTIAL_ENCRYPTION_KEY = 'e'.repeat(64)
  const db = await commerceDatabase()
  try {
    const [org] = (await db.query<any>(`insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country)
      values ('url-clinic','URL Clinic','dental','EUR','Europe/Sofia','lead_generation','bg','BG') returning id`)).rows
    await db.query(`insert into integrations(organization_id,provider,meta_pixel_id,meta_capi_token_encrypted,enabled,test_mode,meta_test_event_code)
      values ($1,'meta_capi','123456',$2,true,true,'T1')`, [org.id, encryptSecret('token')])
    await db.query(`insert into leads(organization_id,name,phone_e164,consent_privacy,consent_marketing,event_id,landing_page,utm_campaign)
      values ($1,'Synthetic Patient','+359888112233',true,true,'ld-url',$2,'implant-promo')`, [org.id, LEAKY])

    // The clinic still sees the full address it captured; only what leaves is reduced.
    const [stored] = (await db.query<any>(`select landing_page from leads where event_id='ld-url'`)).rows
    assert.equal(stored.landing_page, LEAKY)

    await dispatchDueEvents(10, databaseClient(db))
    assert.equal(bodies.length, 1)
    const sent = JSON.parse(bodies[0]).data[0]
    assert.equal(sent.event_name, 'Lead')
    assert.equal(sent.event_source_url, 'https://clinic.example/')
    for (const fragment of ['implant-zapis', 'utm_campaign', 'implant-promo', 'fbclid', 'IwAR-x', 'a%40b.bg', 'user:pw', '#form']) {
      assert.equal(bodies[0].includes(fragment), false, `"${fragment}" must not reach Meta`)
    }
  } finally {
    server.close()
    delete process.env.META_GRAPH_BASE
    await db.close()
  }
})

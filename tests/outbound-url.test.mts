import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { commerceDatabase, databaseClient } from './commerce-test-db.mts'
import { encryptSecret } from '../lib/crypto.ts'
import { dispatchDueEvents } from '../lib/delivery/dispatch.ts'
import { buildMetaBody } from '../lib/delivery/meta.ts'
import { buildPayload, type DeliveryPayload } from '../lib/delivery/payload.ts'
import { outboundPageUrl } from '../lib/delivery/url.ts'

const LEAKY = 'https://user:pw@clinic.example/zapis?utm_campaign=implant-promo&fbclid=IwAR-x&email=a%40b.bg#form'

test('only scheme, host and path survive', () => {
  assert.equal(outboundPageUrl(LEAKY), 'https://clinic.example/zapis')
  assert.equal(outboundPageUrl('https://clinic.example'), 'https://clinic.example/')
  assert.equal(outboundPageUrl('http://clinic.example/a/b/?x=1'), 'http://clinic.example/a/b/')
  assert.equal(outboundPageUrl('  https://clinic.example/#top '), 'https://clinic.example/')
  for (const bad of [undefined, null, '', 'not a url', '/relative?x=1', 'javascript:alert(1)', 'data:text/html,x', 'ftp://clinic.example/x', 'https://clinic.example/' + 'a'.repeat(600)]) {
    assert.equal(outboundPageUrl(bad), undefined, String(bad).slice(0, 40))
  }
})

test('the container payload carries a clean landing page; UTM fields stay separate', () => {
  const payload = buildPayload({
    event: { event_name: 'lead_created', event_id: 'ld-1', occurred_at: '2026-11-15T10:00:00Z', value_minor: null, currency: null, lead_id: 'lead-1' } as never,
    lead: { name: 'Synthetic Patient', phone_e164: '+359888112233', email: null, landing_page: LEAKY, utm_source: 'facebook', utm_campaign: 'implant-promo' } as never,
    organizationSlug: 'clinic',
    testMode: true,
  })
  assert.equal(payload.attribution.landing_page, 'https://clinic.example/zapis')
  assert.equal(payload.attribution.utm_campaign, 'implant-promo', 'explicit attribution fields are unchanged by this')
})

test('Meta never receives a query string, even from a payload built elsewhere', () => {
  const base: DeliveryPayload = {
    client: 'shop', event_name: 'sale', event_id: 'commerce_1', event_time: 1, event_time_iso: '', action_source: 'website',
    test_mode: true, user_data: {}, attribution: { landing_page: 'https://store.example/checkout?session=abc&email=x%40y.z' },
    lead_reference: '', value: 10, currency: 'EUR',
  }
  assert.equal(buildMetaBody(base, { accessToken: 't' }).data[0].event_source_url, 'https://store.example/checkout')
  const malformed = buildMetaBody({ ...base, attribution: { landing_page: 'javascript:alert(1)' } }, { accessToken: 't' })
  assert.equal('event_source_url' in malformed.data[0], false, 'an unusable address is omitted, not sent')
})

test('end to end: a lead captured with a leaky URL reaches Meta with origin and path only', async () => {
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

    // The clinic still sees the full address it captured.
    const [stored] = (await db.query<any>(`select landing_page from leads where event_id='ld-url'`)).rows
    assert.equal(stored.landing_page, LEAKY)

    await dispatchDueEvents(10, databaseClient(db))
    assert.equal(bodies.length, 1)
    const sent = JSON.parse(bodies[0]).data[0]
    assert.equal(sent.event_name, 'Lead')
    assert.equal(sent.event_source_url, 'https://clinic.example/zapis')
    for (const fragment of ['utm_campaign', 'implant-promo', 'fbclid', 'IwAR-x', 'a%40b.bg', 'user:pw', '#form']) {
      assert.equal(bodies[0].includes(fragment), false, `"${fragment}" must not reach Meta`)
    }
  } finally {
    server.close()
    delete process.env.META_GRAPH_BASE
    await db.close()
  }
})

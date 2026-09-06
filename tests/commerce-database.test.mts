import assert from 'node:assert/strict'
import test from 'node:test'
import { commerceDatabase } from './commerce-test-db.mts'

test('commerce migration enforces immutable facts, queue derivation, source identity, RLS and replay', async () => {
  const db = await commerceDatabase()
  try {
    const query = async (sql: string) => (await db.query<Record<string, any>>(sql)).rows
    const [a,b] = await query(`insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country)
      values ('tenant-a','A','retail','EUR','UTC','ecommerce','en','GB'),('tenant-b','B','retail','EUR','UTC','ecommerce','en','GB') returning id`)
    const [ia,ib] = await query(`insert into integrations(organization_id,provider,meta_pixel_id,meta_capi_token_encrypted,enabled,test_mode)
      values ('${a.id}','meta_capi','123456','encrypted',true,true),('${b.id}','meta_capi','654321','encrypted',true,true) returning id`)
    const [ca,cb] = await query(`insert into commerce_connections(organization_id,integration_id,provider,name,signing_secret_encrypted,enabled,source_url,consent_notice_verified)
      values ('${a.id}','${ia.id}','stripe','A','encrypted',true,'https://a.example',true),('${b.id}','${ib.id}','stripe','B','encrypted',true,'https://b.example',true) returning id`)
    const insert = (connection: string, org: string, suffix: string, when = 'now()', consent = true) => `insert into commerce_orders(organization_id,connection_id,provider_event_id,provider_order_id,amount_minor,currency,currency_exponent,occurred_at,consent_marketing,match_data,source_url,livemode)
      values ('${org}','${connection}','evt_${suffix}','pi_${suffix}',1299,'EUR',2,${when},${consent},'{"em":"${'a'.repeat(64)}"}','https://attacker.example',false) returning *`
    const [order] = await query(insert(ca.id,a.id,'one'))
    assert.equal(order.source_url,'https://a.example')
    const [event] = await query(`select * from tracking_events where commerce_order_id='${order.id}'`)
    assert.equal(event.event_name,'sale'); assert.equal(event.lead_id,null)
    const [delivery] = await query(`select * from event_deliveries where tracking_event_id='${event.id}'`)
    assert.equal(delivery.status,'pending')
    await assert.rejects(db.exec(insert(ca.id,a.id,'one')), /duplicate key/)
    await assert.rejects(db.exec(insert(ca.id,b.id,'cross')), /connection|foreign key/)
    await assert.rejects(db.exec(`update commerce_orders set amount_minor=1 where id='${order.id}'`), /immutable/)
    await assert.rejects(db.exec(`delete from commerce_orders where id='${order.id}'`), /immutable/)
    await assert.rejects(db.exec(`update event_deliveries set organization_id='${b.id}' where id='${delivery.id}'`), /foreign key/)
    await assert.rejects(db.exec(`update integrations set meta_pixel_id='777777' where id='${ia.id}'`), /immutable/)
    const [future] = await query(insert(ca.id,a.id,'future',"now()+interval '1 hour'"))
    assert.equal(future.quarantine_reason,'future_event')
    assert.equal((await query(`select id from tracking_events where commerce_order_id='${future.id}'`)).length,0)
    const [old] = await query(insert(ca.id,a.id,'old',"now()-interval '8 days'"))
    assert.equal(old.quarantine_reason,'expired_event')
    const [noConsent] = await query(insert(ca.id,a.id,'noConsent','now()',false))
    assert.deepEqual(noConsent.match_data,{})
    const [skipped] = await query(`select d.status from event_deliveries d join tracking_events e on e.id=d.tracking_event_id where e.commerce_order_id='${noConsent.id}'`)
    assert.equal(skipped.status,'skipped_no_consent')
    await query(insert(cb.id,b.id,'other'))
    const user = '11111111-1111-4111-8111-111111111111'
    await db.exec(`insert into auth.users(id,email) values('${user}','member@example.test'); insert into organization_members(organization_id,user_id) values('${a.id}','${user}');
      set role authenticated; select set_config('request.jwt.claim.sub','${user}',false);`)
    const visible = await query('select distinct organization_id from commerce_orders')
    assert.deepEqual(visible.map(row=>row.organization_id),[a.id])
    assert.equal((await query('select * from commerce_connections')).length,0)
    assert.equal((await query(`select * from event_deliveries where organization_id='${b.id}'`)).length,0)
    await assert.rejects(db.exec(insert(ca.id,a.id,'injected')),/permission denied/)
    await assert.rejects(db.exec(`select replay_commerce_delivery('${a.id}','${delivery.id}')`), /forbidden/)
    await db.exec(`reset role; update profiles set is_platform_admin=true where id='${user}'; update event_deliveries set status='failed',permanent_failure=true where id='${delivery.id}'; set role authenticated;`)
    await assert.rejects(db.exec(`select replay_commerce_delivery('${b.id}','${delivery.id}')`),/not replayable/)
    await db.exec(`select replay_commerce_delivery('${a.id}','${delivery.id}')`)
    const [replayed] = await query(`select * from event_deliveries where id='${delivery.id}'`)
    assert.equal(replayed.tracking_event_id,event.id); assert.equal(replayed.permanent_failure,false)
    await db.exec(`reset role; update event_deliveries set status='failed',permanent_failure=true where id='${delivery.id}';`)
    assert.equal((await query(`select * from claim_event_deliveries(5,'${event.id}')`)).length,0)
  } finally { await db.close() }
})

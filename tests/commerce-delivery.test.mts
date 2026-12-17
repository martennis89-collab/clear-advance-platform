import assert from 'node:assert/strict'
import test from 'node:test'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { commerceDatabase, databaseClient } from './commerce-test-db.mts'
import { receiveCommercePurchase } from '../lib/commerce/receive.ts'
import { encryptSecret } from '../lib/crypto.ts'
import { dispatchDueEvents } from '../lib/delivery/dispatch.ts'

test('signed HTTP purchase → PostgreSQL trigger → Meta receipt, duplicate protection, retry and permanent failure', async () => {
  const db = await commerceDatabase()
  process.env.CREDENTIAL_ENCRYPTION_KEY = 'b'.repeat(64)
  const received: any[] = []; let responseStatus = 200
  const server = createServer((req,res) => {
    let raw = ''; req.on('data', chunk=>raw+=chunk); req.on('end',()=>{
      received.push({ url: req.url, body: JSON.parse(raw) })
      res.writeHead(responseStatus, { 'Content-Type':'application/json' }).end(responseStatus === 200 ? '{"events_received":1}' : '{"error":{"code":100,"message":"private response must not be stored"}}')
    })
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  process.env.META_GRAPH_BASE = `http://127.0.0.1:${(server.address() as any).port}`
  const client = databaseClient(db)
  const query = async (sql: string,values: unknown[] = []) => (await db.query<Record<string,any>>(sql,values)).rows
  try {
    const [org] = await query(`insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country) values('http-test','HTTP test','retail','EUR','UTC','ecommerce','en','GB') returning id`)
    const [destination] = await query(`insert into integrations(organization_id,provider,meta_pixel_id,meta_capi_token_encrypted,enabled,test_mode,meta_test_event_code,approved_events) values($1,'meta_capi','123456',$2,true,true,'TEST123','{lead_created,lead_qualified,appointment_booked,appointment_attended,sale}') returning id`,[org.id,encryptSecret('test-token')])
    const secret = 'whsec_testEndpointSecret'
    const [connection] = await query(`insert into commerce_connections(organization_id,integration_id,provider,name,signing_secret_encrypted,enabled,source_url,consent_notice_verified) values($1,$2,'stripe','Test',$3,true,'https://store.example',true) returning id`,[org.id,destination.id,encryptSecret(secret)])
    const send = async (suffix: string, key=secret, overrides: Record<string,unknown> = {}) => {
      const now = Math.floor(Date.now()/1000)
      const raw = JSON.stringify({ id:`evt_${suffix}`,created:now,type:'checkout.session.completed',livemode:false, organization_id:'attacker',meta_pixel_id:'654321',data:{object:{object:'checkout.session',mode:'payment',payment_status:'paid',payment_intent:`pi_${suffix}`,amount_total:1299,currency:'eur',consent:{promotions:'opt_in'},customer_details:{email:'buyer@example.test'}}},...overrides })
      const signature = `t=${now},v1=${createHmac('sha256',key).update(`${now}.${raw}`).digest('hex')}`
      const deferred: (()=>Promise<void>)[] = []
      const response = await receiveCommercePurchase(new Request('http://local/api',{method:'POST',body:raw,headers:{'stripe-signature':signature}}),connection.id,client,work=>deferred.push(work))
      for (const work of deferred) await work()
      return response
    }
    assert.equal((await send('forged','another-secret')).status,400)
    assert.equal((await query('select id from commerce_orders')).length,0)
    assert.equal((await send('paid')).status,200)
    assert.equal(received.length,1)
    assert.equal(received[0].url,'/v25.0/123456/events')
    assert.equal(received[0].body.test_event_code,'TEST123')
    assert.equal(received[0].body.data[0].custom_data.value,12.99)
    assert.equal(received[0].body.data[0].custom_data.currency,'EUR')
    assert.equal(received[0].body.data[0].custom_data.order_id,'pi_paid')
    assert.equal(JSON.stringify(received).includes('buyer@example.test'),false)
    assert.equal((await query('select status from event_deliveries'))[0].status,'delivered')
    assert.equal((await send('paid')).status,200)
    assert.equal((await query('select id from commerce_orders')).length,1)
    assert.equal(received.length,1)
    responseStatus = 503
    await send('transient')
    const [failed] = await query(`select * from event_deliveries where status='failed'`)
    assert.equal(failed.permanent_failure,false)
    const retryEventId = received.at(-1).body.data[0].event_id
    await query(`update event_deliveries set next_attempt_at=now() where id=$1`,[failed.id])
    responseStatus = 200
    await dispatchDueEvents(5,client)
    assert.equal(received.at(-1).body.data[0].event_id,retryEventId)
    assert.equal((await query(`select status from event_deliveries where id=$1`,[failed.id]))[0].status,'delivered')
    responseStatus = 400
    await send('permanent')
    const [permanent] = await query('select * from event_deliveries where permanent_failure')
    assert.ok(permanent)
    assert.equal(permanent.last_error.includes('private response'),false)
    await query(`update event_deliveries set next_attempt_at=now() where id=$1`,[permanent.id])
    const count = received.length
    await dispatchDueEvents(5,client)
    assert.equal(received.length,count)
    await send('future',secret,{created:Math.floor(Date.now()/1000)+3600})
    assert.equal(received.length,count)
    assert.equal((await query(`select quarantine_reason from commerce_orders where provider_order_id='pi_future'`))[0].quarantine_reason,'future_event')
    await query(`update integrations set test_mode=false where id=$1`,[destination.id])
    await send('testleak')
    assert.equal(received.length,count)
  } finally {
    server.closeAllConnections(); await new Promise<void>(resolve=>server.close(()=>resolve()))
    delete process.env.META_GRAPH_BASE
    await db.close()
  }
})

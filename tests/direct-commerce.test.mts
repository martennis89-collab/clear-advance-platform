import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { directOrder, verifyDirectSignature } from '../lib/commerce/direct.ts'
import { commerceDatabase } from './commerce-test-db.mts'

const SECRET = 'shop-signing-secret'
const HASH = 'a'.repeat(64)

const sign = (raw: string, at = Date.now(), secret = SECRET) => {
  const t = Math.floor(at / 1000)
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`
}

const order = (over: Record<string, unknown> = {}) => ({
  order_id: 'ORD-2026-0042',
  amount_minor: 2990,
  currency: 'BGN',
  occurred_at: new Date().toISOString(),
  consent_marketing: true,
  livemode: true,
  user_data: { em: HASH, ph: 'b'.repeat(64), fbp: 'fb.1.1700000000.123' },
  ...over,
})

test('a cash-on-delivery order is accepted the same as a card one', () => {
  const fact = directOrder(order(), true, true)
  assert.equal(fact.provider_order_id, 'ORD-2026-0042')
  assert.equal(fact.amount_minor, 2990)
  assert.equal(fact.currency, 'BGN')
  assert.equal(fact.currency_exponent, 2)
  assert.equal(fact.consent_marketing, true)
})

test("the shop's own order id is the deduplication key", () => {
  // A shop still reporting Purchase itself keys on its order id. If we invented
  // our own, Meta would count the same sale twice and bid on doubled revenue.
  const fact = directOrder(order(), true, true)
  assert.equal(fact.provider_event_id, 'ORD-2026-0042')
})

test('identifiers must arrive hashed; a raw email is refused, never hashed for them', () => {
  assert.throws(
    () => directOrder(order({ user_data: { em: 'reader@example.bg' } }), true, true),
    /unhashed_em/,
  )
})

test('advertising cookies pass through unhashed, because Meta matches them literally', () => {
  const fact = directOrder(order(), true, true)
  assert.equal(fact.match_data.fbp, 'fb.1.1700000000.123')
  assert.equal(fact.match_data.em, HASH)
})

test('without consent no identifiers are kept at all', () => {
  const fact = directOrder(order({ consent_marketing: false }), true, true)
  assert.deepEqual(fact.match_data, {})
  assert.equal(fact.consent_marketing, false)
})

test('a shop whose consent notice is unverified cannot assert consent for anyone', () => {
  const fact = directOrder(order(), false, true)
  assert.equal(fact.consent_marketing, false)
  assert.deepEqual(fact.match_data, {})
})

test('a test order on a live connection is refused rather than quietly counted', () => {
  assert.throws(() => directOrder(order({ livemode: false }), true, true), /livemode_mismatch/)
})

test('nonsense amounts and currencies are refused', () => {
  assert.throws(() => directOrder(order({ amount_minor: 0 }), true, true), /invalid_amount/)
  assert.throws(() => directOrder(order({ amount_minor: 12.5 }), true, true), /invalid_amount/)
  assert.throws(() => directOrder(order({ currency: 'ZZZ' }), true, true), /unsupported_currency/)
  assert.throws(() => directOrder(order({ occurred_at: 'yesterday' }), true, true), /invalid_occurred_at/)
})

test('a valid signature is accepted and a tampered body is not', () => {
  const raw = JSON.stringify(order())
  verifyDirectSignature(raw, sign(raw), SECRET)
  assert.throws(() => verifyDirectSignature(raw + ' ', sign(raw), SECRET), /invalid_signature/)
  assert.throws(() => verifyDirectSignature(raw, sign(raw, Date.now(), 'wrong'), SECRET), /invalid_signature/)
})

test('an old or future signature is refused, so a captured request cannot be replayed', () => {
  const raw = JSON.stringify(order())
  assert.throws(
    () => verifyDirectSignature(raw, sign(raw, Date.now() - 10 * 60 * 1000), SECRET),
    /invalid_signature/,
  )
  assert.throws(
    () => verifyDirectSignature(raw, sign(raw, Date.now() + 10 * 60 * 1000), SECRET),
    /invalid_signature/,
  )
})

test('the conversion event Meta receives is keyed on the shop order id', async () => {
  const db = await commerceDatabase()
  try {
    const query = async (sql: string) => (await db.query<Record<string, any>>(sql)).rows
    const [org] = await query(`insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country)
      values ('iliana','Iliana','retail','BGN','Europe/Sofia','ecommerce','bg','BG') returning id`)
    const [destination] = await query(`insert into integrations(organization_id,provider,meta_pixel_id,meta_capi_token_encrypted,enabled,test_mode)
      values ('${org.id}','meta_capi','123456','encrypted',true,false) returning id`)
    const [connection] = await query(`insert into commerce_connections(organization_id,integration_id,provider,name,signing_secret_encrypted,enabled,livemode,source_url,consent_notice_verified)
      values ('${org.id}','${destination.id}','direct','Shop','encrypted',true,true,'https://ilianastoykova.bg',true) returning id`)

    const [row] = await query(`insert into commerce_orders(organization_id,connection_id,provider_event_id,provider_order_id,amount_minor,currency,currency_exponent,occurred_at,consent_marketing,match_data,source_url,livemode)
      values ('${org.id}','${connection.id}','ORD-2026-0042','ORD-2026-0042',2990,'BGN',2,now(),true,'{"em":"${HASH}"}','https://ilianastoykova.bg',true) returning id`)

    const [event] = await query(`select * from tracking_events where commerce_order_id='${row.id}'`)
    assert.equal(event.event_name, 'sale')
    // Not our internal uuid: the shop's order id, so a Purchase her own backend
    // already sent collapses into the same conversion instead of doubling it.
    assert.equal(event.event_id, 'ORD-2026-0042')
    assert.equal(Number(event.value_minor), 2990)
    assert.equal(event.currency, 'BGN')
  } finally {
    await db.close()
  }
})

test('an order carrying Meta cookies is accepted, and one smuggling data in them is not', async () => {
  const db = await commerceDatabase()
  try {
    const query = async (sql: string) => (await db.query<Record<string, any>>(sql)).rows
    const [org] = await query(`insert into organizations(slug,name,industry,currency,timezone,client_type,locale,default_phone_country)
      values ('cookies','Cookies','retail','EUR','Europe/Sofia','ecommerce','bg','BG') returning id`)
    const [destination] = await query(`insert into integrations(organization_id,provider,meta_pixel_id,meta_capi_token_encrypted,enabled,test_mode)
      values ('${org.id}','meta_capi','123456','encrypted',true,false) returning id`)
    const [connection] = await query(`insert into commerce_connections(organization_id,integration_id,provider,name,signing_secret_encrypted,enabled,livemode,source_url,consent_notice_verified)
      values ('${org.id}','${destination.id}','direct','Shop','encrypted',true,true,'https://shop.example',true) returning id`)

    const insert = (suffix: string, match: string) =>
      `insert into commerce_orders(organization_id,connection_id,provider_event_id,provider_order_id,amount_minor,currency,currency_exponent,occurred_at,consent_marketing,match_data,source_url,livemode)
       values ('${org.id}','${connection.id}','${suffix}','${suffix}',2990,'EUR',2,now(),true,'${match}','https://shop.example',true) returning id`

    // The regression: every order from someone who actually clicked an ad
    // carries these, and they were being rejected outright.
    const [order] = await query(
      insert('ORD-1', `{"em":"${HASH}","fbp":"fb.1.1700000000.1234567890","fbc":"fb.1.1700000000.IwAR-test"}`),
    )
    const [stored] = await query(`select match_data from commerce_orders where id='${order.id}'`)
    assert.equal(stored.match_data.fbp, 'fb.1.1700000000.1234567890')
    assert.equal(stored.match_data.em, HASH)

    // Shape is checked as well as name, so a raw email cannot ride in as "fbp"
    // and end up stored in the clear.
    await assert.rejects(
      db.exec(insert('ORD-2', '{"fbp":"reader@example.bg"}')),
      /normalized hashes/,
    )
    await assert.rejects(
      db.exec(insert('ORD-3', '{"em":"reader@example.bg"}')),
      /normalized hashes/,
    )
  } finally {
    await db.close()
  }
})

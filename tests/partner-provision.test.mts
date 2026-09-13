import assert from 'node:assert/strict'
import test from 'node:test'
import { bearerToken, generateApiKey } from '../lib/ingest/apiKeys.ts'
import { generatePartnerKey, partnerBearerToken } from '../lib/ingest/partnerKeys.ts'
import { partnerOrganizationSlug, validateProvisionRequest } from '../lib/ingest/partnerProvision.ts'

const SLUG = /^[a-z0-9][a-z0-9-]{0,46}[a-z0-9]$/

test('a partner key can never be presented as an ingestion key, or the reverse', () => {
  const partner = generatePartnerKey().key
  const ingestion = generateApiKey().key
  assert.equal(bearerToken(`Bearer ${partner}`), null)
  assert.equal(partnerBearerToken(`Bearer ${ingestion}`), null)
  assert.equal(partnerBearerToken(`Bearer ${partner}`), partner)
  assert.equal(bearerToken(`Bearer ${ingestion}`), ingestion)
})

test('a provision request needs a reference and a name, and nothing else is read', () => {
  assert.deepEqual(
    validateProvisionRequest({ external_ref: 'a058d401-4e8f-4c31-acc0-1291b301438c', name: '  Dental   Center  ', currency: 'USD' }),
    { ok: true, value: { externalRef: 'a058d401-4e8f-4c31-acc0-1291b301438c', name: 'Dental Center' } },
  )
  assert.deepEqual(validateProvisionRequest(null), { ok: false, field: 'body' })
  assert.deepEqual(validateProvisionRequest([]), { ok: false, field: 'body' })
  assert.deepEqual(validateProvisionRequest({ name: 'x' }), { ok: false, field: 'external_ref' })
  assert.deepEqual(validateProvisionRequest({ external_ref: '../../etc', name: 'x' }), { ok: false, field: 'external_ref' })
  assert.deepEqual(validateProvisionRequest({ external_ref: 'ref-1', name: '   ' }), { ok: false, field: 'name' })
  assert.deepEqual(validateProvisionRequest({ external_ref: 'ref-1', name: 'x'.repeat(201) }), { ok: false, field: 'name' })
})

test('workspace ids read as the clinic, even when the name is Cyrillic', () => {
  const slug = partnerOrganizationSlug('zubite', 'ref-1', 'Дентален център Астра')
  assert.match(slug, /^zubite-dentalen-tsentar-astra-[0-9a-f]{6}$/)
  assert.match(slug, SLUG)
})

test('workspace ids are always valid, whatever the name', () => {
  for (const name of ['', '!!!', 'Щ'.repeat(200), 'a - - b', 'Dr. Иван Петров & Партньори ООД — Хасково']) {
    const slug = partnerOrganizationSlug('zubite', 'ref-1', name)
    assert.match(slug, SLUG, name)
    assert.ok(slug.length <= 48, name)
  }
})

test('the id depends on the reference, not the name', () => {
  const same = partnerOrganizationSlug('zubite', 'ref-1', 'Clinic')
  assert.notEqual(partnerOrganizationSlug('zubite', 'ref-2', 'Clinic'), same)
  assert.equal(
    partnerOrganizationSlug('zubite', 'ref-1', 'Renamed Clinic').slice(-6),
    same.slice(-6),
  )
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { validateLeadContactUpdate } from '../lib/ingest/leadUpdate.ts'

test('normalizes a complete CRM contact update', () => {
  const result = validateLeadContactUpdate({
    name: '  Maria Petrova ', phone: '0888 123 456', email: ' maria@example.com ',
  })
  assert.deepEqual(result, { ok: true, update: {
    name: 'Maria Petrova', phone_e164: '+359888123456', email: 'maria@example.com',
  } })
})

test('allows an email to be cleared without clearing required identity', () => {
  assert.deepEqual(validateLeadContactUpdate({ email: null }), {
    ok: true, update: { email: null },
  })
})

test('rejects empty, malformed and unknown-only updates', () => {
  assert.deepEqual(validateLeadContactUpdate({}), { ok: false, field: 'body' })
  assert.deepEqual(validateLeadContactUpdate({ phone: '123' }), { ok: false, field: 'phone' })
  assert.deepEqual(validateLeadContactUpdate({ email: 'bad' }), { ok: false, field: 'email' })
  assert.deepEqual(validateLeadContactUpdate({ owner: 'not-a-CA-field' }), { ok: false, field: 'body' })
})

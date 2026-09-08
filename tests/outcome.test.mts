import assert from 'node:assert/strict'
import test from 'node:test'
import { validateOutcome } from '../lib/ingest/outcome.ts'

const base = (over: Record<string, unknown> = {}) => ({
  source_system: 'zubite',
  source_event_id: 'op-12345',
  outcome: 'appointment_attended',
  occurred_at: new Date().toISOString(),
  lead_reference: '6a7d5612-a94a-57bc-e75a-0681000000aa',
  ...over,
})

const ok = (body: Record<string, unknown>) => {
  const r = validateOutcome(body)
  assert.ok(r.ok, `expected valid, got ${r.ok ? '' : r.error}`)
  return r.value
}

const rejects = (body: Record<string, unknown>, error: string) => {
  const r = validateOutcome(body)
  assert.equal(r.ok, false)
  if (!r.ok) assert.equal(r.error, error)
}

test('an attended appointment is accepted', () => {
  const v = ok(base())
  assert.equal(v.outcome, 'appointment_attended')
  assert.equal(v.source_event_id, 'op-12345')
})

test('a sale carries money in minor units and a currency', () => {
  const v = ok(base({ outcome: 'sale', amount_minor: 400000, currency: 'eur' }))
  assert.equal(v.amount_minor, 400000)
  assert.equal(v.currency, 'EUR')
})

test('the source operation id is required, and never invented for the caller', () => {
  // Generating one here would defeat idempotency entirely: a retry would arrive
  // with a different generated id and create a second sale.
  rejects(base({ source_event_id: undefined }), 'source_event_id_required')
  rejects(base({ source_event_id: '   ' }), 'source_event_id_required')
})

test('a future date is refused at the door rather than by Meta hours later', () => {
  const future = new Date(Date.now() + 3 * 86400_000).toISOString()
  rejects(base({ occurred_at: future }), 'occurred_at_in_future')
})

test('a lead must be identified, and only by an id', () => {
  rejects(base({ lead_reference: undefined }), 'lead_required')
  rejects(base({ lead_reference: 'not-a-uuid' }), 'invalid_lead_reference')
  // Identifying by their own id is the other permitted route.
  assert.equal(ok(base({ lead_reference: undefined, source_lead_id: 'zub-99' })).source_lead_id, 'zub-99')
})

test('money on something that is not a sale is refused, not quietly dropped', () => {
  // Silently ignoring it would hide the caller's mistake until someone asked
  // why the revenue never appeared.
  rejects(base({ amount_minor: 400000 }), 'amount_not_allowed')
})

test('a sale with nonsense money is refused', () => {
  rejects(base({ outcome: 'sale', currency: 'EUR' }), 'invalid_amount_minor')
  rejects(base({ outcome: 'sale', amount_minor: 0, currency: 'EUR' }), 'invalid_amount_minor')
  rejects(base({ outcome: 'sale', amount_minor: 12.5, currency: 'EUR' }), 'invalid_amount_minor')
  rejects(base({ outcome: 'sale', amount_minor: 4000 }), 'invalid_currency')
  rejects(base({ outcome: 'sale', amount_minor: 4000, currency: 'euro' }), 'invalid_currency')
})

test('only the three known outcomes are accepted', () => {
  rejects(base({ outcome: 'won' }), 'invalid_outcome')
  rejects(base({ outcome: 'lead_created' }), 'invalid_outcome')
  for (const kind of ['appointment_booked', 'appointment_attended']) {
    assert.equal(ok(base({ outcome: kind })).outcome, kind)
  }
})

test('a source system name is constrained, so it cannot smuggle anything', () => {
  rejects(base({ source_system: 'Zubite; drop' }), 'invalid_source_system')
  rejects(base({ source_system: undefined }), 'invalid_source_system')
})

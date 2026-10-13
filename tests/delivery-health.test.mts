import assert from 'node:assert/strict'
import test from 'node:test'
import { summariseDeliveries, type DeliveryRow } from '../lib/delivery/health.ts'

const delivered = (at: string): DeliveryRow => ({ status: 'delivered', delivered_at: at })

test('counts each status apart', () => {
  const health = summariseDeliveries([
    delivered('2026-09-06T08:19:00Z'),
    delivered('2026-09-06T09:11:00Z'),
    { status: 'pending' },
    { status: 'failed', last_error: 'Meta is unreachable', permanent_failure: false },
    { status: 'skipped_no_consent' },
  ])

  assert.equal(health.delivered, 2)
  assert.equal(health.pending, 1)
  assert.equal(health.failed, 1)
  assert.equal(health.unsendable, 0)
  assert.equal(health.skipped, 1)
})

test('the latest delivery wins whatever order the rows arrive in', () => {
  const health = summariseDeliveries([
    delivered('2026-09-06T09:11:00Z'),
    delivered('2026-09-06T08:19:00Z'),
  ])
  assert.equal(health.lastDeliveredAt, '2026-09-06T09:11:00Z')
})

// The case this module was written for: a sale reported eleven days late can
// never be sent, and counting it as a failure left the client reading "Failing"
// for ever while every event since went through.
test('a permanent failure is not a failing client', () => {
  const health = summariseDeliveries([
    delivered('2026-10-01T10:00:00Z'),
    {
      status: 'failed',
      last_error: 'Older than the seven days Meta accepts.',
      permanent_failure: true,
    },
  ])

  assert.equal(health.failed, 0)
  assert.equal(health.unsendable, 1)
  assert.equal(health.lastUnsendableError, 'Older than the seven days Meta accepts.')
  // Nothing for the operator to retry, so nothing is offered.
  assert.equal(health.lastError, null)
})

test('a retryable failure alongside a permanent one still reports itself', () => {
  const health = summariseDeliveries([
    { status: 'failed', last_error: 'gone for good', permanent_failure: true },
    { status: 'failed', last_error: 'try again', permanent_failure: false },
  ])

  assert.equal(health.failed, 1)
  assert.equal(health.unsendable, 1)
  assert.equal(health.lastError, 'try again')
  assert.equal(health.lastUnsendableError, 'gone for good')
})

test('a missing permanent_failure column reads as retryable', () => {
  // Older rows predate the column, and defaulting them to unsendable would
  // quietly stop retrying deliveries that were only ever waiting on Meta.
  const health = summariseDeliveries([{ status: 'failed', last_error: 'HTTP 500' }])
  assert.equal(health.failed, 1)
  assert.equal(health.unsendable, 0)
})

test('an empty queue is a healthy one, not an unknown one', () => {
  const health = summariseDeliveries([])
  assert.deepEqual(health, {
    delivered: 0,
    pending: 0,
    failed: 0,
    unsendable: 0,
    skipped: 0,
    lastDeliveredAt: null,
    lastError: null,
    lastUnsendableError: null,
  })
})

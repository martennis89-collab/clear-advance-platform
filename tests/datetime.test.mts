import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isFutureInstant,
  utcIsoToZonedLocalInput,
  zonedLocalToUtcIso,
} from '../lib/datetime.ts'

test('interprets operator-entered sale time in the organisation timezone', () => {
  assert.equal(
    zonedLocalToUtcIso('2026-09-06T14:46', 'Europe/Sofia'),
    '2026-09-06T11:46:00.000Z',
  )
})

test('formats the browser maximum in the organisation timezone', () => {
  assert.equal(
    utcIsoToZonedLocalInput('2026-09-06T11:46:30.000Z', 'Europe/Sofia'),
    '2026-09-06T14:46',
  )
  assert.equal(utcIsoToZonedLocalInput('not-a-date', 'Europe/Sofia'), null)
})

test('rejects future or invalid business-fact timestamps', () => {
  const now = Date.parse('2026-09-06T11:46:30.000Z')
  assert.equal(isFutureInstant('2026-09-06T11:46:31.000Z', now), true)
  assert.equal(isFutureInstant('2026-09-06T11:46:30.000Z', now), false)
  assert.equal(isFutureInstant('2026-09-06T11:45:00.000Z', now), false)
  assert.equal(isFutureInstant('not-a-date', now), true)
})

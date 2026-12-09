import assert from 'node:assert/strict'
import test from 'node:test'
import { firstQualifiedAt, monthLabel, monthOf, monthRange, parseMonth, recentMonths } from '../lib/leads/month.ts'

test('only a real YYYY-MM is a month', () => {
  assert.equal(parseMonth('2026-11'), '2026-11')
  assert.equal(parseMonth('2026-13'), null)
  assert.equal(parseMonth('2026-00'), null)
  assert.equal(parseMonth('2026-1'), null)
  assert.equal(parseMonth("2026-11'; drop"), null)
  assert.equal(parseMonth(undefined), null)
})

test("a month starts and ends at the clinic's midnight, summer and winter time alike", () => {
  // Sofia is UTC+2 in winter and UTC+3 in summer.
  assert.deepEqual(monthRange('2026-11', 'Europe/Sofia'), { from: '2026-10-31T22:00:00.000Z', to: '2026-11-30T22:00:00.000Z' })
  assert.deepEqual(monthRange('2026-07', 'Europe/Sofia'), { from: '2026-06-30T21:00:00.000Z', to: '2026-07-31T21:00:00.000Z' })
  // the months the clocks change in
  assert.deepEqual(monthRange('2026-03', 'Europe/Sofia'), { from: '2026-02-28T22:00:00.000Z', to: '2026-03-31T21:00:00.000Z' })
  assert.deepEqual(monthRange('2026-10', 'Europe/Sofia'), { from: '2026-09-30T21:00:00.000Z', to: '2026-10-31T22:00:00.000Z' })
  // December runs into the next year
  assert.deepEqual(monthRange('2026-12', 'Europe/Sofia'), { from: '2026-11-30T22:00:00.000Z', to: '2026-12-31T22:00:00.000Z' })
  assert.deepEqual(monthRange('2026-11', 'UTC'), { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' })
  assert.equal(monthRange('nonsense', 'Europe/Sofia'), null)
})

test('a lead just after midnight on the 1st belongs to the new month in the clinic, whatever UTC says', () => {
  assert.equal(monthOf('2026-10-31T22:30:00.000Z', 'Europe/Sofia'), '2026-11')
  assert.equal(monthOf('2026-10-31T21:59:00.000Z', 'Europe/Sofia'), '2026-10')
  const { from, to } = monthRange('2026-11', 'Europe/Sofia')!
  assert.equal('2026-10-31T22:30:00.000Z' >= from && '2026-10-31T22:30:00.000Z' < to, true)
  assert.equal('2026-10-31T21:59:00.000Z' >= from, false)
})

test('the picker lists this month and the ones before it, newest first', () => {
  assert.deepEqual(recentMonths('2026-12-09T10:00:00.000Z', 'Europe/Sofia', 4), ['2026-12', '2026-11', '2026-10', '2026-09'])
  assert.deepEqual(recentMonths('2026-02-01T10:00:00.000Z', 'Europe/Sofia', 3), ['2026-02', '2026-01', '2025-12'])
  // 23:30 UTC on the 31st is already January in Sofia
  assert.equal(recentMonths('2026-12-31T23:30:00.000Z', 'Europe/Sofia', 1)[0], '2027-01')
  assert.equal(recentMonths('2026-12-09T10:00:00.000Z', 'Europe/Sofia').length, 24)
})

test('months are named in the reader’s language', () => {
  assert.equal(monthLabel('2026-11', 'en'), 'November 2026')
  assert.equal(monthLabel('2026-11', 'bg'), 'ноември 2026')
})

test('qualified means reached Qualified at some point; the first time is the one kept', () => {
  const first = firstQualifiedAt([
    { lead_id: 'a', to_status: 'qualified', created_at: '2026-11-05T10:00:00.000Z' },
    { lead_id: 'a', to_status: 'booked', created_at: '2026-11-06T10:00:00.000Z' }, // moved on: still a qualified lead
    { lead_id: 'b', to_status: 'contacted', created_at: '2026-11-05T10:00:00.000Z' }, // never qualified
    { lead_id: 'c', to_status: 'qualified', created_at: '2026-11-20T10:00:00.000Z' }, // back and forth:
    { lead_id: 'c', to_status: 'qualified', created_at: '2026-11-12T10:00:00.000Z' }, // the earlier one counts
  ])
  assert.deepEqual([...first.entries()].sort(), [['a', '2026-11-05T10:00:00.000Z'], ['c', '2026-11-12T10:00:00.000Z']])
})

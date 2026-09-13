import assert from 'node:assert/strict'
import test from 'node:test'
import {
  decodeLeadFeedCursor,
  encodeLeadFeedCursor,
  leadFeedLimit,
  safeLeadFeedTouch,
  validFeedSince,
} from '../lib/ingest/leadFeed.ts'

test('lead feed cursor round-trips the stable created-at and id pair', () => {
  const value = {
    createdAt: '2026-09-13T12:30:00.000Z',
    id: '6a7d5612-a94a-47bc-a75a-0681000000aa',
  }
  assert.deepEqual(decodeLeadFeedCursor(encodeLeadFeedCursor(value)), value)
})

test('lead feed rejects malformed cursors instead of restarting from the beginning', () => {
  assert.equal(decodeLeadFeedCursor('not-a-cursor'), null)
  assert.equal(decodeLeadFeedCursor(encodeLeadFeedCursor({
    createdAt: 'not-a-date',
    id: '6a7d5612-a94a-47bc-a75a-0681000000aa',
  })), null)
})

test('lead feed limits remain bounded', () => {
  assert.equal(leadFeedLimit(null), 50)
  assert.equal(leadFeedLimit('0'), 1)
  assert.equal(leadFeedLimit('500'), 100)
  assert.equal(leadFeedLimit('nonsense'), 50)
})

test('lead feed validates the initial lower bound', () => {
  assert.equal(validFeedSince('2026-09-13T00:00:00+00:00'), '2026-09-13T00:00:00+00:00')
  assert.equal(validFeedSince('yesterday'), null)
})

test('lead feed returns campaign context but strips advertising identifiers', () => {
  assert.deepEqual(safeLeadFeedTouch({
    utm_source: 'google', utm_medium: 'cpc', campaign_id: 'campaign-1',
    landing_page: '/implants', gclid: 'secret-click', fbclid: 'secret-meta',
    nested: { unsafe: true },
  }), {
    utm_source: 'google', utm_medium: 'cpc', campaign_id: 'campaign-1',
    landing_page: '/implants',
  })
})

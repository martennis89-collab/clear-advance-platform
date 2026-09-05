import assert from 'node:assert/strict'
import test from 'node:test'
import type { NextRequest } from 'next/server'
import { hasBearerSecret } from '../lib/cron-auth.ts'

function request(authorization?: string): NextRequest {
  return { headers: new Headers(authorization ? { authorization } : {}) } as NextRequest
}

test('scheduled endpoints reject a missing server secret', () => {
  assert.equal(hasBearerSecret(request('Bearer presented'), undefined), false)
})

test('scheduled endpoints reject missing and malformed bearer headers', () => {
  assert.equal(hasBearerSecret(request(), 'expected'), false)
  assert.equal(hasBearerSecret(request('Basic expected'), 'expected'), false)
})

test('scheduled endpoints accept only the exact bearer secret', () => {
  assert.equal(hasBearerSecret(request('Bearer expected'), 'expected'), true)
  assert.equal(hasBearerSecret(request('Bearer different'), 'expected'), false)
  assert.equal(hasBearerSecret(request('Bearer expected-extra'), 'expected'), false)
})

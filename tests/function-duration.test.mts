import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'

/**
 * Every route or page that sends conversions must set its own maxDuration and
 * it must outlast the dispatcher's budget plus one request, or Vercel cuts the
 * function mid-send. Not inherited: the project default depends on whether
 * Fluid Compute is on, which is a dashboard setting.
 */
const read = (path: string) => readFileSync(path, 'utf8')
const dispatch = read('lib/delivery/dispatch.ts')
const num = (name: string) => Number(new RegExp(`const ${name} = ([0-9_]+)`).exec(dispatch)![1].replace(/_/g, ''))
const worstCaseMs = num('RUN_BUDGET_MS') + num('REQUEST_TIMEOUT_MS')

const SENDERS = [
  'app/api/v1/dispatch/route.ts',
  'app/api/v1/outcomes/route.ts',
  'app/api/v1/leads/route.ts',
  'app/api/v1/commerce/[connection]/route.ts',
  'app/o/[org]/leads/[id]/page.tsx',
  'app/admin/clients/[slug]/page.tsx',
]

test('every sender sets a maxDuration that outlasts a full dispatcher run', () => {
  for (const file of SENDERS) {
    const match = /export const maxDuration = (\d+)/.exec(read(file))
    assert.ok(match, `${file} must export maxDuration`)
    assert.ok(Number(match[1]) * 1000 > worstCaseMs, `${file}: ${match[1]} s is not above ${worstCaseMs / 1000} s`)
    assert.ok(Number(match[1]) <= 300, `${file}: stay within the Hobby maximum of 300 s`)
  }
})

/**
 * lib/leads/create.ts sends ONE event for the lead it just stored (no run budget, so
 * the worst case is one request). The routes that reach it must outlast that request.
 */
const SINGLE_EVENT_CALLER = 'lib/leads/create.ts'
const SINGLE_EVENT_ROUTES = ['app/api/v1/leads/route.ts', 'app/api/v1/assistant/lead/route.ts']

test('routes that create a lead outlast one outbound request', () => {
  const requestMs = num('REQUEST_TIMEOUT_MS')
  for (const file of SINGLE_EVENT_ROUTES) {
    const match = /export const maxDuration = (\d+)/.exec(read(file))
    assert.ok(match, `${file} must export maxDuration`)
    assert.ok(Number(match[1]) * 1000 > requestMs * 2, `${file}: ${match[1]} s leaves no room for a send plus the database`)
  }
})

test('no other route or action file imports the dispatcher without being listed', () => {
  const files = execSync(`grep -rlE "delivery/dispatch" app lib --include=*.ts --include=*.tsx || true`, { encoding: 'utf8' }).split('\n').filter(Boolean)
  const known = new Set([...SENDERS, 'app/o/[org]/leads/actions.ts', 'app/admin/clients/actions.ts', 'app/admin/clients/commerce-actions.ts', 'lib/commerce/receive.ts', 'lib/delivery/dispatch.ts', SINGLE_EVENT_CALLER])
  assert.deepEqual(files.filter((f) => !known.has(f)), [], 'a new dispatcher caller needs a maxDuration review')
})

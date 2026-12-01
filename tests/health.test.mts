import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import test from 'node:test'
import { commerceDatabase } from './commerce-test-db.mts'
import { checkDatabase } from '../lib/health.ts'
import { GET } from '../app/api/health/route.ts'

/** A stand-in for Supabase's REST API that answers however the test says. */
async function fakeSupabase(answer: (res: import('node:http').ServerResponse) => void) {
  const seen: { method?: string; url?: string; apikey?: string }[] = []
  const server: Server = createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, apikey: req.headers.apikey as string })
    answer(res)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as any).port}`
  return { url, seen, close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }) }
}

function useEnv(url: string) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = url
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-test-key'
}

test('healthy: 200, an anonymous health_check() call, nothing else in the body', async () => {
  const supabase = await fakeSupabase((res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end('true'))
  try {
    useEnv(supabase.url)
    const response = await GET()
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, service: 'clear-advance-platform', database: 'ok' })
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(supabase.seen[0].method, 'POST')
    assert.equal(supabase.seen[0].url, '/rest/v1/rpc/health_check')
    assert.equal(supabase.seen[0].apikey, 'anon-test-key', 'the anon key, never the service-role key')
  } finally {
    await supabase.close()
  }
})

test('database error: 503 and no error detail leaks', async () => {
  const supabase = await fakeSupabase((res) =>
    res.writeHead(503, { 'Content-Type': 'application/json' })
      .end('{"message":"connection to server at db.internal (10.0.0.5), port 5432 failed","code":"PGRST000"}'),
  )
  try {
    useEnv(supabase.url)
    const response = await GET()
    assert.equal(response.status, 503)
    const body = await response.text()
    assert.deepEqual(JSON.parse(body), { ok: false, service: 'clear-advance-platform', database: 'unavailable' })
    assert.doesNotMatch(body, /10\.0\.0\.5|5432|PGRST|db\.internal/)
  } finally {
    await supabase.close()
  }
})

test('an answer other than true is not health', async () => {
  const supabase = await fakeSupabase((res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end('null'))
  try {
    useEnv(supabase.url)
    assert.deepEqual(await checkDatabase(), { ok: false })
  } finally {
    await supabase.close()
  }
})

test('a database that hangs is reported unavailable within the timeout', async () => {
  const supabase = await fakeSupabase(() => { /* never answers */ })
  try {
    useEnv(supabase.url)
    const started = Date.now()
    assert.deepEqual(await checkDatabase(undefined, 300), { ok: false })
    assert.ok(Date.now() - started < 2_000, 'does not wait for the platform timeout')
  } finally {
    await supabase.close()
  }
})

test('unreachable or unconfigured is unavailable, never a thrown error', async () => {
  useEnv('http://127.0.0.1:1')
  assert.deepEqual(await checkDatabase(undefined, 1_000), { ok: false })
  delete process.env.NEXT_PUBLIC_SUPABASE_URL
  assert.deepEqual(await checkDatabase(), { ok: false })
  const response = await GET()
  assert.equal(response.status, 503)
})

test('anon may call health_check() and nothing else changes: still no table access', async () => {
  const db = await commerceDatabase()
  try {
    await db.exec(`set role anon;`)
    const [{ health_check }] = (await db.query<{ health_check: boolean }>(`select public.health_check()`)).rows
    assert.equal(health_check, true)
    await assert.rejects(db.query(`select id from organizations limit 1`), /permission denied/)
  } finally {
    await db.close()
  }
})

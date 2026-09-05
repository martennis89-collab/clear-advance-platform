/**
 * Drain the delivery queue once, the same way production will.
 *
 *   npm run dispatch
 *
 * Posts to the running application's dispatch endpoint rather than reaching
 * into the database, so this exercises the real authorisation path. In
 * production a Vercel Cron entry calls the same endpoint on a schedule.
 */
import { loadEnv, requireEnv } from './env.mjs'

loadEnv()

const baseUrl = (process.env.VERIFY_BASE_URL ?? 'http://127.0.0.1:3100').replace(/\/$/, '')
const secret = requireEnv('DISPATCH_SECRET')
const batch = process.argv[2] ?? '50'

const response = await fetch(`${baseUrl}/api/v1/dispatch?batch=${encodeURIComponent(batch)}`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${secret}` },
})

const body = await response.json().catch(() => ({}))
if (!response.ok) {
  console.error(`Dispatch failed (${response.status}):`, body)
  process.exit(1)
}

console.log(
  `considered ${body.considered}, delivered ${body.delivered}, failed ${body.failed}, skipped ${body.skipped}`,
)

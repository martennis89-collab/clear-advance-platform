/**
 * Record that a named person approved specific knowledge entries.
 *
 *   npm run assistant:approve -- --org snap-dental-care --service invisalign \
 *       --by "Д-р Сашка Хаджиева" clinic-identity doctor
 *
 *   npm run assistant:approve -- --shared --service invisalign \
 *       --by "Д-р Сашка Хаджиева" what-is-invisalign wear-time
 *
 * Every slug is typed out. There is deliberately no --all: an answer goes in
 * front of patients because somebody read that answer.
 *
 * Note the shared layer is shared: approving a --shared entry approves it for
 * every client whose assistant covers that service.
 */
import { createClient } from '@supabase/supabase-js'
import { approveEntries } from '../lib/assistant/seed.ts'
import { loadEnv, requireEnv } from './env.mjs'

loadEnv()

const args = process.argv.slice(2)
const option = (name: string) => {
  const index = args.indexOf(name)
  if (index === -1) return null
  const [, value] = args.splice(index, 2)
  return value ?? null
}
const orgSlug = option('--org')
const service = option('--service')
const approvedBy = option('--by')
const locale = option('--locale') ?? 'bg'
const sharedIndex = args.indexOf('--shared')
const shared = sharedIndex !== -1
if (shared) args.splice(sharedIndex, 1)
const slugs = args

if (!service || !approvedBy || slugs.length === 0 || shared === Boolean(orgSlug)) {
  console.error(
    'Usage: npm run assistant:approve -- (--org <slug> | --shared) --service <service> --by "<approver>" <entry-slug>...',
  )
  process.exit(1)
}

const admin = createClient(
  requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
  requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
  { auth: { persistSession: false, autoRefreshToken: false } },
)

let organizationId: string | null = null
if (orgSlug) {
  const { data } = await admin.from('organizations').select('id').eq('slug', orgSlug).maybeSingle()
  if (!data) {
    console.error(`No organisation with slug "${orgSlug}".`)
    process.exit(1)
  }
  organizationId = data.id
}

const result = await approveEntries(admin, { organizationId, service, locale, slugs, approvedBy })
console.log(`Approved by ${approvedBy}: ${result.approved.join(', ') || 'none'}`)
if (result.missing.length) {
  console.error(`Not found (nothing changed for these): ${result.missing.join(', ')}`)
  process.exit(1)
}

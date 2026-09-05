/**
 * Create a user. There is no self-service signup, so this is how anyone gets in.
 *
 *   node scripts/create-user.mjs <email> <password> --platform-admin
 *   node scripts/create-user.mjs <email> <password> --org <slug> [--role owner]
 *
 * A platform admin is Clear Advance staff and reads across every client. An org
 * member reads only their own organisation.
 */
import { createClient } from '@supabase/supabase-js'
import { loadEnv, requireEnv } from './env.mjs'

loadEnv()

const [email, password, ...flags] = process.argv.slice(2)
if (!email || !password) {
  console.error('Usage: node scripts/create-user.mjs <email> <password> [--platform-admin] [--org <slug>] [--role <owner|admin|member|viewer>]')
  process.exit(1)
}

const platformAdmin = flags.includes('--platform-admin')
const orgSlug = flags[flags.indexOf('--org') + 1]
const role = flags.includes('--role') ? flags[flags.indexOf('--role') + 1] : 'member'

if (!platformAdmin && !flags.includes('--org')) {
  console.error('Pass --platform-admin or --org <slug>: a user with neither has nothing to see.')
  process.exit(1)
}

const admin = createClient(
  requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
  requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
  { auth: { persistSession: false, autoRefreshToken: false } },
)

const { data: created, error: createError } = await admin.auth.admin.createUser({
  email,
  password,
  // No mail server in front of this yet; the account is usable immediately.
  email_confirm: true,
})
if (createError) {
  console.error('Could not create the user:', createError.message)
  process.exit(1)
}

const userId = created.user.id

if (platformAdmin) {
  const { error } = await admin
    .from('profiles')
    .update({ is_platform_admin: true })
    .eq('id', userId)
  if (error) {
    console.error('User created but the platform-admin flag failed:', error.message)
    process.exit(1)
  }
  console.log(`Platform admin created: ${email} (${userId})`)
} else {
  const { data: org, error: orgError } = await admin
    .from('organizations')
    .select('id, name')
    .eq('slug', orgSlug)
    .maybeSingle()
  if (orgError || !org) {
    console.error(`No organisation with slug "${orgSlug}".`)
    process.exit(1)
  }

  const { error } = await admin
    .from('organization_members')
    .insert({ organization_id: org.id, user_id: userId, role })
  if (error) {
    console.error('User created but membership failed:', error.message)
    process.exit(1)
  }
  console.log(`${role} of ${org.name} created: ${email} (${userId})`)
}

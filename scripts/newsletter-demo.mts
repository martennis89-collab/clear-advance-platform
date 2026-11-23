/**
 * Fill a LOCAL database with an invented clinic's newsletter, so the screens
 * can be looked at: `npx tsx scripts/newsletter-demo.mts`.
 *
 * Invented people only (example.test addresses). It refuses to run against
 * anything but a local Supabase, and it sends nothing: the "provider" below is
 * an object in this file. It goes through the same services the application
 * uses, as the signed-in owner and operator, so what it produces is what the
 * real flow produces - including one issue sent and reported on.
 *
 * The passwords it generates are written to .newsletter-demo.local.json, which
 * is git-ignored, and are not printed.
 */
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { dispatchIssue, recordProviderEvent, unsubscribeByToken } from '../lib/newsletter/dispatch.ts'
import type { NewsletterMessage, NewsletterProvider } from '../lib/newsletter/provider.ts'
import { addSubscriber, adoptMaster, approveIssue, getIssue, listMasters, saveClinicSettings, scheduleIssue, seedLibrary, setFrequency, setMasterReview, stopSubscriber, type Actor } from '../lib/newsletter/service.ts'
import { loadEnv, requireEnv } from './env.mjs'

loadEnv()
const url = requireEnv('NEXT_PUBLIC_SUPABASE_URL')
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url)) {
  console.error('This script only runs against a local Supabase (http://127.0.0.1:<port>). Refusing.')
  process.exit(1)
}
const anonKey = requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY')
const admin = createClient(url, requireEnv('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } })

const password = () => randomBytes(12).toString('base64url')
const accounts: Record<string, { email: string; password: string }> = {}

async function account(key: string, email: string, o: { platformAdmin?: boolean } = {}): Promise<{ id: string; db: SupabaseClient }> {
  const secret = password()
  const { data, error } = await admin.auth.admin.createUser({ email, password: secret, email_confirm: true })
  if (error || !data.user) throw new Error(`could not create ${key}: ${error?.message}`)
  if (o.platformAdmin) await admin.from('profiles').update({ is_platform_admin: true }).eq('id', data.user.id)
  accounts[key] = { email, password: secret }
  const db = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const signedIn = await db.auth.signInWithPassword({ email, password: secret })
  if (signedIn.error) throw new Error(`could not sign in ${key}: ${signedIn.error.message}`)
  return { id: data.user.id, db }
}

async function organisation(slug: string, name: string, locale: 'bg' | 'en'): Promise<string> {
  const { data, error } = await admin
    .from('organizations')
    .insert({ slug, name, industry: 'dental', currency: 'EUR', timezone: 'Europe/Sofia', client_type: 'lead_generation', locale, default_phone_country: 'BG' })
    .select('id')
    .single()
  if (error) throw new Error(`could not create ${slug}: ${error.message}`)
  return data.id as string
}

class DemoProvider implements NewsletterProvider {
  id = 'demo'
  sent = new Map<string, string>()
  async send(message: NewsletterMessage, key: string) {
    void message.one_click_url
    const provider_id = `demo_${key.slice(-12)}_${randomBytes(4).toString('hex')}`
    this.sent.set(message.to, provider_id)
    return { provider_id }
  }
}

const EVIDENCE = 'Отбелязано поле „Искам да получавам седмичния бюлетин“ във формата на сайта (текст v1)'
const NAMES = ['Мария', 'Петър', 'Анна', 'Иван', 'Елена', 'Никола', 'Ралица', 'Георги', 'Десислава', 'Стоян']

const a = await organisation('demo-dental', 'Дентален център Демо', 'bg')
const b = await organisation('demo-ortho', 'Demo Ortho Studio', 'en')
const owner = await account('owner_demo_dental', 'owner@demo-dental.example.test')
const reception = await account('reception_demo_dental', 'reception@demo-dental.example.test')
const ownerB = await account('owner_demo_ortho', 'owner@demo-ortho.example.test')
const manager = await account('agency_manager', 'manager@agency.example.test', { platformAdmin: true })
const editor = await account('agency_unassigned', 'editor@agency.example.test', { platformAdmin: true })
void editor
for (const [org, user, role] of [[a, owner.id, 'owner'], [a, reception.id, 'member'], [b, ownerB.id, 'owner']] as const) {
  await admin.from('organization_members').insert({ organization_id: org, user_id: user, role })
}

const agency: Actor = { userId: manager.id, source: 'agency' }
const asOwner: Actor = { userId: owner.id, source: 'staff' }
const asReception: Actor = { userId: reception.id, source: 'staff' }

// The operator's part: module on, sender set and verified, the manager assigned to one clinic only.
for (const [org, from] of [[a, 'Дентален център Демо <news@demo-dental.example.test>'], [b, 'Demo Ortho Studio <news@demo-ortho.example.test>']] as const) {
  // The row already exists: every clinic is created with the module on (migration 0037).
  await manager.db.from('newsletter_settings').update({ enabled: true, sender_from: from, updated_by: manager.id }).eq('organization_id', org)
}
await manager.db.from('newsletter_settings').update({ sender_verified: true, sending_enabled: true }).eq('organization_id', a)
await manager.db.from('newsletter_agency_assignments').insert({ organization_id: a, user_id: manager.id })
await manager.db.from('newsletter_global').update({ sending_paused: false }).eq('id', true)
await saveClinicSettings(owner.db, a, { sender_reply_to: 'office@demo-dental.example.test', click_tracking: true, brand: { phone: '+359 2 000 0000', website: 'https://demo-dental.example.test', address: 'София, ул. Примерна 1' } }, asOwner)

// The library: the twelve drafts, three of them reviewed (by an invented reviewer).
await seedLibrary(manager.db, agency)
const masters = await listMasters(manager.db)
for (const m of masters.slice(0, 3)) await setMasterReview(manager.db, m.id, { reviewer: 'д-р Примерна Тестова, ортодонт (измислен рецензент)', ready: true }, agency, '2026-11-12T09:00:00.000Z')

// The clinic's list: forty people who asked for it, and a few who did not.
const emails: string[] = []
for (let i = 0; i < 40; i++) {
  const email = `patient${String(i + 1).padStart(2, '0')}@example.test`
  await addSubscriber(reception.db, a, { email, first_name: NAMES[i % NAMES.length], permission: 'opt_in', evidence: EVIDENCE, source: 'form', consent_text_version: 'v1', occurred_at: `2026-11-${String(2 + (i % 9)).padStart(2, '0')}T09:00:00.000Z` }, asReception)
  emails.push(email)
}
for (const email of ['quiz.only1@example.test', 'quiz.only2@example.test', 'quiz.only3@example.test']) {
  await addSubscriber(reception.db, a, { email, first_name: 'Иван', permission: 'review_required', source: 'import' }, asReception)
}
const idOf = async (email: string) => (await admin.from('newsletter_subscribers').select('id, unsubscribe_token').eq('organization_id', a).eq('email_normalized', email).single()).data as { id: string; unsubscribe_token: string }
await setFrequency(reception.db, a, (await idOf(emails[37])).id, 'fortnightly', asReception)
await setFrequency(reception.db, a, (await idOf(emails[38])).id, 'paused', asReception)
await stopSubscriber(reception.db, a, (await idOf(emails[39])).id, 'manual', asReception)

// Issue 1: approved, scheduled for Tuesday 17 November 10:00 Sofia, and sent.
const provider = new DemoProvider()
const first = await adoptMaster(owner.db, a, masters[0].id, asOwner)
await approveIssue(owner.db, a, first, (await getIssue(owner.db, a, first)).version, asOwner)
await scheduleIssue(owner.db, a, first, '2026-11-17T10:00', asOwner, '2026-11-14T10:00:00.000Z')
const result = await dispatchIssue(admin, await getIssue(owner.db, a, first), { now: '2026-11-17T08:00:00.000Z', provider, envOn: true, baseUrl: 'https://app.example.test' })
if (result.outcome !== 'sent') throw new Error(`the demo issue was not sent: ${result.outcome} ${result.blockers.join(',')}`)

let n = 0
const event = (email: string, type: Parameters<typeof recordProviderEvent>[1]['type'], minutes: number) =>
  recordProviderEvent(admin, { event_id: `demo_evt_${++n}`, provider_id: provider.sent.get(email)!, type, occurred_at: new Date(Date.parse('2026-11-17T08:00:00.000Z') + minutes * 60_000).toISOString() })
const received = emails.filter((email) => provider.sent.has(email))
for (const email of received.slice(0, 33)) await event(email, 'delivered', 2)
await event(received[33], 'bounced', 3)
await event(received[34], 'delivered', 2)
await event(received[34], 'complained', 40)
for (const email of received.slice(0, 9)) await event(email, 'clicked', 25)
for (const email of received.slice(0, 14)) await event(email, 'opened', 20)
await unsubscribeByToken(admin, (await idOf(received[5])).unsubscribe_token, '2026-11-17T11:30:00.000Z')

// Issue 2: approved and scheduled for the coming Tuesday. Issue 3: a draft waiting for the owner.
const second = await adoptMaster(owner.db, a, masters[1].id, asOwner)
await approveIssue(owner.db, a, second, (await getIssue(owner.db, a, second)).version, asOwner)
await scheduleIssue(owner.db, a, second, '2026-11-24T10:00', asOwner, new Date().toISOString())
await adoptMaster(manager.db, a, masters[2].id, agency)
await adoptMaster(manager.db, a, masters[3].id, agency) // not reviewed: cannot be approved

// The second clinic: its own small list, sharing one address with the first.
await addSubscriber(ownerB.db, b, { email: emails[0], first_name: 'Maria', permission: 'opt_in', evidence: 'Ticked the newsletter box on the clinic form (wording v1)', source: 'form' }, { userId: ownerB.id, source: 'staff' })
await addSubscriber(ownerB.db, b, { email: 'ortho.only@example.test', permission: 'opt_in', evidence: 'Asked at reception on 18.11.2026, noted by the receptionist', source: 'staff' }, { userId: ownerB.id, source: 'staff' })

// Back to how a clinic really starts: sending not allowed, the global stop on.
await manager.db.from('newsletter_settings').update({ sending_enabled: false }).eq('organization_id', a)
await manager.db.from('newsletter_global').update({ sending_paused: true }).eq('id', true)

writeFileSync('.newsletter-demo.local.json', JSON.stringify({ url, accounts }, null, 2))
console.log(`Done. ${received.length} messages recorded for issue 1 (none left this machine). Accounts: ${Object.keys(accounts).join(', ')} - passwords in .newsletter-demo.local.json`)

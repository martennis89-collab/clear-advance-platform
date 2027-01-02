import assert from 'node:assert/strict'
import test from 'node:test'
import { clinicReport, csv } from '../lib/newsletter/analytics.ts'
import { MIN_COHORT, dateRange, type IssueRow } from '../lib/newsletter/domain.ts'
import { dispatchIssue, recordProviderEvent, unsubscribeByToken, type DispatchContext } from '../lib/newsletter/dispatch.ts'
import type { NewsletterMessage, NewsletterProvider } from '../lib/newsletter/provider.ts'
import { NewsletterError, addSubscriber, adoptMaster, approveIssue, createMaster, getIssue, getMaster, listIssues, listMasters, scheduleIssue, seedLibrary, type Actor } from '../lib/newsletter/service.ts'
import { NOW, clinic, database, followupClient, rows, user, type Clinic } from './followup-harness.mts'

type Database = Awaited<ReturnType<typeof database>>

/** Tuesday 24 November 2026, 10:00 in Sofia. */
const TUESDAY = '2026-11-24T08:00:00.000Z'
const LATER = '2026-11-25T10:00:00.000Z'

class Provider implements NewsletterProvider {
  id = 'fake'
  sent = new Map<string, { provider_id: string; message: NewsletterMessage }>()
  async send(message: NewsletterMessage, key: string) {
    const had = this.sent.get(key)
    if (had) return { provider_id: had.provider_id }
    const provider_id = `nl_${crypto.randomUUID()}`
    this.sent.set(key, { provider_id, message })
    return { provider_id }
  }
  idOf(to: string) { return [...this.sent.values()].find((s) => s.message.to === to)!.provider_id }
}

async function setup() {
  const db = await database()
  const admin = await user(db, true)
  const adminDb = followupClient(db, admin)
  await seedLibrary(adminDb, { userId: admin, source: 'agency' })
  await db.query(`update public.newsletter_global set sending_paused = false`)
  const provider = new Provider()
  const ctx: DispatchContext = { now: TUESDAY, provider, envOn: true, baseUrl: 'https://app.example.test' }
  return { db, admin, adminDb, provider, ctx, service: followupClient(db) }
}

async function nlClinic(db: Database, tracking = true): Promise<Clinic> {
  const c = await clinic(db, { module: false })
  await db.query(
    `insert into public.newsletter_settings (organization_id, enabled, sending_enabled, sender_from, sender_verified, click_tracking) values ($1, true, true, $2, true, $3)
     on conflict (organization_id) do update set enabled = true, sending_enabled = true, sender_from = excluded.sender_from, sender_verified = true, click_tracking = excluded.click_tracking`,
    [c.id, `Клиника <news@${c.slug}.example.test>`, tracking],
  )
  return c
}

const owner = (c: Clinic): Actor => ({ userId: c.owner, source: 'staff' })
const EVIDENCE = 'Отбелязано поле за бюлетин във формата на сайта, 12.11.2026'

async function subscribe(db: Database, c: Clinic, count: number, prefix: string): Promise<string[]> {
  const emails: string[] = []
  for (let i = 0; i < count; i++) {
    const email = `${prefix}${i}@example.test`
    await addSubscriber(followupClient(db, c.reception), c.id, { email, permission: 'opt_in', evidence: EVIDENCE, source: 'form', occurred_at: '2026-11-20T09:00:00.000Z' }, { userId: c.reception, source: 'staff' })
    emails.push(email)
  }
  return emails
}

async function send(w: Awaited<ReturnType<typeof setup>>, c: Clinic, n: number): Promise<IssueRow> {
  const master = (await listMasters(w.adminDb))[n]
  const mine = followupClient(w.db, c.owner)
  const id = await adoptMaster(mine, c.id, master.id, owner(c))
  await approveIssue(mine, c.id, id, (await getIssue(mine, c.id, id)).version, owner(c))
  await scheduleIssue(mine, c.id, id, '2026-11-24T10:00', owner(c), NOW)
  const issue = await getIssue(mine, c.id, id)
  assert.equal((await dispatchIssue(w.service, issue, w.ctx)).outcome, 'sent')
  return getIssue(mine, c.id, id)
}

test('a clinic’s report: counts with their denominators, filters, the best issue, and nobody else’s numbers', async () => {
  const w = await setup()
  const a = await nlClinic(w.db)
  const b = await nlClinic(w.db)
  const emails = await subscribe(w.db, a, MIN_COHORT + 2, 'a')
  await subscribe(w.db, b, 3, 'b')

  const first = await send(w, a, 0)
  await send(w, b, 0)
  let n = 0
  const event = (to: string, type: Parameters<typeof recordProviderEvent>[1]['type']) => recordProviderEvent(w.service, { event_id: `e${++n}`, provider_id: w.provider.idOf(to), type, occurred_at: '2026-11-24T08:05:00.000Z' })
  for (const to of emails.slice(0, MIN_COHORT)) await event(to, 'delivered')
  await event(emails[MIN_COHORT], 'bounced')
  for (const to of emails.slice(0, 6)) await event(to, 'clicked')
  await event(emails[0], 'clicked') // the same person again
  await event(emails[1], 'opened')
  const [{ unsubscribe_token }] = await rows<{ unsubscribe_token: string }>(w.db, `select unsubscribe_token from newsletter_subscribers where organization_id = $1 and email_normalized = $2`, [a.id, emails[2]])
  await unsubscribeByToken(w.service, unsubscribe_token, '2026-11-24T09:00:00.000Z')
  // A suppression is stamped by the database clock when it is recorded, which in a test run is whatever day the
  // suite happens to run on; this test passed only until the fixed window below stopped containing "today". The
  // fixture puts each suppression at the moment the test says it happened, so the result holds on any date. The
  // guard that forbids editing a suppression is the product's, and is set aside only for this fixture write.
  await w.db.exec(`alter table public.newsletter_suppressions disable trigger newsletter_suppressions_guard`)
  try {
    await w.db.query(
      `update public.newsletter_suppressions set created_at = case reason when 'hard_bounce' then '2026-11-24T08:05:00.000Z'::timestamptz else '2026-11-24T09:00:00.000Z'::timestamptz end
        where organization_id = $1`,
      [a.id],
    )
  } finally {
    await w.db.exec(`alter table public.newsletter_suppressions enable trigger newsletter_suppressions_guard`)
  }

  const mine = followupClient(w.db, a.owner)
  const org = { id: a.id, timezone: 'Europe/Sofia' }
  const range = dateRange(LATER, 'Europe/Sofia', { days: '7' })
  const r = await clinicReport(mine, org, range, { clickTracking: true, locale: 'bg' })

  assert.deepEqual([r.totals.intended, r.totals.accepted, r.totals.delivered, r.totals.bounced], [MIN_COHORT + 2, MIN_COHORT + 2, MIN_COHORT, 1])
  assert.deepEqual(r.totals.deliveryRate, { n: MIN_COHORT, of: MIN_COHORT + 2, pct: Math.round((MIN_COHORT / (MIN_COHORT + 2)) * 1000) / 10 }, 'delivered is a share of accepted, not of intended')
  assert.deepEqual([r.totals.clickers, r.totals.clickRate?.of], [6, MIN_COHORT], 'six people clicked; seven clicks were recorded')
  assert.equal(r.totals.openers, 1)
  assert.equal(r.totals.unsubscribed, 1)
  assert.deepEqual(r.growth, { added: MIN_COHORT + 2, bySource: { form: MIN_COHORT + 2 }, unsubscribed: 1, bounced: 1, complained: 0, net: MIN_COHORT })
  assert.equal(r.subscribedNow, MIN_COHORT)
  assert.equal(r.issuesSent, 1)
  assert.equal(r.issues.length, 1)
  assert.equal(r.best?.issue.id, first.id)
  assert.deepEqual(r.trend.map((x) => [x.week, x.delivered, x.unsubscribed]), [['2026-11-16', 0, 0], ['2026-11-23', MIN_COHORT, 1]])
  assert.deepEqual(r.topics.map((x) => [x.topic, x.comparable]), [[first.topic, true]])

  // With click tracking off the figure is absent, not zero - whatever events arrived.
  const off = await clinicReport(mine, org, range, { clickTracking: false, locale: 'bg' })
  assert.deepEqual([off.totals.clickers, off.totals.clickRate], [null, null])

  // Filters: another topic, another issue, an earlier period - each is empty rather than wrong.
  const otherTopic = await clinicReport(mine, org, range, { topic: 'diet', clickTracking: true, locale: 'bg' })
  assert.deepEqual([otherTopic.totals.intended, otherTopic.totals.deliveryRate.pct, otherTopic.issues.length], [0, null, 0])
  const thisIssue = await clinicReport(mine, org, range, { issueId: first.id, clickTracking: true, locale: 'bg' })
  assert.equal(thisIssue.totals.delivered, MIN_COHORT)
  const earlier = await clinicReport(mine, org, dateRange(LATER, 'Europe/Sofia', { from: '2026-10-01', to: '2026-10-31' }), { clickTracking: true, locale: 'bg' })
  assert.deepEqual([earlier.totals.intended, earlier.growth.added, earlier.best], [0, 0, null])
  // The period before is what "compared with" reads.
  const next = await clinicReport(mine, org, dateRange('2026-12-02T10:00:00.000Z', 'Europe/Sofia', { days: '7' }), { clickTracking: true, locale: 'bg' })
  assert.deepEqual([next.totals.delivered, next.previous.delivered], [0, MIN_COHORT])

  // The other clinic's report holds the other clinic's three, and too few to name a "best".
  const theirs = await clinicReport(followupClient(w.db, b.owner), { id: b.id, timezone: 'Europe/Sofia' }, range, { clickTracking: true, locale: 'bg' })
  assert.deepEqual([theirs.totals.intended, theirs.totals.delivered, theirs.best, theirs.topics[0].comparable], [3, 0, null, false])
  // And asking for clinic A's report as clinic B returns nothing at all.
  const leaked = await clinicReport(followupClient(w.db, b.owner), org, range, { clickTracking: true, locale: 'bg' })
  assert.deepEqual([leaked.totals.intended, leaked.subscribedNow, leaked.issues.length, leaked.growth.added], [0, 0, 0, 0])

  // The agency's cross-clinic figures agree with the clinic's own, and name nobody.
  const summary = ((await w.adminDb.rpc('newsletter_agency_summary', { p_from: range.from, p_to: range.to })).data ?? []) as Record<string, unknown>[]
  const row = summary.find((s) => s.organization_id === a.id)!
  assert.deepEqual([Number(row.intended), Number(row.accepted), Number(row.delivered), Number(row.bounced), Number(row.clickers), Number(row.unsubscribes), Number(row.subscribed)], [MIN_COHORT + 2, MIN_COHORT + 2, MIN_COHORT, 1, 6, 1, MIN_COHORT])
  assert.deepEqual([Number(row.new_from_form), Number(row.new_from_staff)], [MIN_COHORT + 2, 0], 'where the new subscribers came from')
  assert.doesNotMatch(JSON.stringify(summary), /@|example\.test/)
})

test('an agency user hands an article to a clinic without being able to read that clinic’s issues or people', async () => {
  const w = await setup()
  const c = await nlClinic(w.db)
  await subscribe(w.db, c, 1, 'solo')
  const master = (await listMasters(w.adminDb))[1]
  const id = await adoptMaster(w.adminDb, c.id, master.id, { userId: w.admin, source: 'agency' })
  assert.deepEqual((await w.adminDb.from('newsletter_issues').select('*').eq('id', id)).data, [], 'not assigned: the copy exists but is not theirs to read')
  const issue = (await listIssues(followupClient(w.db, c.owner), c.id)).find((i) => i.id === id)!
  assert.deepEqual([issue.status, issue.approved_version, issue.signoff.includes('{{clinic.name}}')], ['scheduled', null, true], 'it arrives scheduled and unchecked')
  // A clinic cannot switch its own module or sending on, or call its own sender verified.
  for (const patch of [{ sending_enabled: true, enabled: false }, { sender_verified: false }, { sender_from: 'Друг <other@example.test>' }]) {
    const { error } = await followupClient(w.db, c.owner).from('newsletter_settings').update(patch).eq('organization_id', c.id)
    assert.equal(error?.code, '42501', JSON.stringify(patch))
  }
  // A handed-over article that is already sent keeps the text it has.
  await send(w, c, 1)
  await assert.rejects(adoptMaster(w.adminDb, c.id, master.id, { userId: w.admin, source: 'agency' }), NewsletterError)
})

test('a new article starts as an unreviewed draft with the next number, and only the agency can start one', async () => {
  const w = await setup()
  const before = await listMasters(w.adminDb)
  const id = await createMaster(w.adminDb, { title: 'Електрическа или обикновена четка?', topic: 'oral_hygiene' }, { userId: w.admin, source: 'agency' })
  const m = await getMaster(w.adminDb, id)
  assert.deepEqual([m.number, m.editorial_status, m.medical_review_status, m.subject], [Math.max(...before.map((x) => x.number)) + 1, 'draft', 'not_reviewed', 'Електрическа или обикновена четка?'])
  await assert.rejects(createMaster(w.adminDb, { title: 'A', topic: 'diet' }, { userId: w.admin, source: 'agency' }), NewsletterError)
  const c = await nlClinic(w.db)
  await assert.rejects(createMaster(followupClient(w.db, c.owner), { title: 'Статия на клиника', topic: 'diet' }, owner(c)))
})

test('a downloaded file cannot run as a formula, and quotes survive', () => {
  assert.equal(csv([['a', 'b'], ['=1+1', 'x,"y"'], [null, 3]]), 'a,b\r\n\'=1+1,"x,""y"""\r\n,3\r\n')
  assert.equal(csv([['@cmd', '+1', '-1']]), "'@cmd,'+1,'-1\r\n")
})

test('migration 0036 can be applied a second time over existing data without error or loss', async () => {
  const db = await database()
  const before = await rows<{ n: number }>(db, `select count(*)::int as n from newsletter_subscribers`)
  const { readFile } = await import('node:fs/promises')
  await db.exec(await readFile('supabase/migrations/0036_newsletter.sql', 'utf8'))
  assert.deepEqual(await rows(db, `select count(*)::int as n from newsletter_subscribers`), before)
  assert.deepEqual(await rows(db, `select sending_paused from newsletter_global`), [{ sending_paused: false }], 'a re-run does not reset a switch')
})

test('migration 0041 can be applied again - also after 0036 was re-run - without error, loss or a reset', async () => {
  const db = await database()
  const { readFile } = await import('node:fs/promises')
  const sql = await readFile('supabase/migrations/0041_newsletter_approval_model.sql', 'utf8')
  const issues = () => rows(db, `select id, status, version, approved_version, approval_kind, approved_by, send_at, disapproved_at from newsletter_issues order by id`)
  await db.exec(sql)
  const before = await issues()
  assert.ok(before.length > 0)
  await db.exec(sql)
  await db.exec(sql)
  assert.deepEqual(await issues(), before, 'no issue is approved, moved or rescheduled by a re-run')
  assert.deepEqual(await rows(db, `select sending_paused from newsletter_global`), [{ sending_paused: false }])
  // The review gate is gone, there is one claim function, and the model's constraints are in place once.
  assert.deepEqual(await rows(db, `select count(*)::int as n from pg_constraint where conname in ('newsletter_master_ready_reviewed', 'newsletter_issues_approved_named')`), [{ n: 0 }])
  assert.deepEqual(await rows(db, `select count(*)::int as n from pg_proc where proname = 'claim_newsletter_issue'`), [{ n: 1 }])
  assert.deepEqual(await rows(db, `select count(*)::int as n from pg_constraint where conname in ('newsletter_issues_sent_approved', 'newsletter_issues_disapproval_check', 'newsletter_issues_approval_kind_check', 'newsletter_issues_status_check')`), [{ n: 4 }])
  // Nothing in it touches a sending switch or a sender.
  assert.doesNotMatch(sql.replace(/--.*$/gm, ''), /sending_enabled|sender_verified|sending_paused/)
})

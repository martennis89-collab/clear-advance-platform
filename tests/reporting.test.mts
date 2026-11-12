import assert from 'node:assert/strict'
import test from 'node:test'
import type { NextRequest } from 'next/server'
import { buildMonthlyReportEmail, sendMonthlyReportIfDue, type OrgForReport, type ReportSendStore } from '../lib/monthly-report.ts'
import { organizationSettings } from '../lib/organization-settings.ts'
import { fetchCampaignSpend, spendToMinor, syncOrganizationSpend, type SpendStore } from '../lib/reporting/meta-spend.ts'
import {
  buildMonthlyReport,
  costPer,
  daysBefore,
  localDate,
  previousMonth,
  shiftMonth,
  topCampaignByAttended,
  type MonthlyReport,
} from '../lib/reporting/report.ts'
import { GET as monthlyReportGET } from '../app/api/v1/maintenance/monthly-report/route.ts'
import { GET as syncSpendGET } from '../app/api/v1/maintenance/sync-spend/route.ts'

// ----------------------------------------------------------------- money

test('spend is parsed as text, exactly, to the cent', () => {
  assert.equal(spendToMinor('1234.5'), 123450)
  assert.equal(spendToMinor('0.07'), 7)
  assert.equal(spendToMinor('12'), 1200)
  assert.equal(spendToMinor('0.995'), 100)
  assert.equal(spendToMinor('0.994'), 99)
  assert.equal(spendToMinor('0'), 0)
  assert.equal(spendToMinor('-1'), null)
  assert.equal(spendToMinor('1,234.50'), null)
  assert.equal(spendToMinor(undefined), null)
})

// ---------------------------------------------------------------- months

test('months and days are calendar arithmetic in the clinic\'s timezone', () => {
  // 31 December 22:30 UTC is already 1 January in Sofia.
  const newYear = new Date('2026-12-31T22:30:00Z')
  assert.equal(localDate(newYear, 'Europe/Sofia'), '2027-01-01')
  assert.equal(previousMonth(newYear, 'Europe/Sofia'), '2026-12')
  assert.equal(previousMonth(newYear, 'UTC'), '2026-11')
  assert.equal(shiftMonth('2026-01', -1), '2025-12')
  assert.equal(shiftMonth('2026-12', 1), '2027-01')
  assert.equal(daysBefore('2026-03-01', 1), '2026-02-28')
})

// ------------------------------------------------------------ Meta fetch

type Call = { url: string; auth: string | null }

function fakeMeta(pages: Array<{ status?: number; body: unknown }>, account: unknown = { currency: 'EUR', timezone_name: 'Europe/Sofia' }) {
  const calls: Call[] = []
  const queue = [{ body: account }, ...pages]
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, auth: new Headers(init?.headers).get('authorization') })
    const next = queue.shift()!
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 })
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}

const row = (date: string, id: string, spend: string) => ({
  date_start: date,
  campaign_id: id,
  campaign_name: `Campaign ${id}`,
  spend,
  impressions: '1000',
  inline_link_clicks: '25',
})

test('spend is read per campaign per day, following Meta\'s pages, with the token in a header', async () => {
  const { calls, fetchImpl } = fakeMeta([
    { body: { data: [row('2026-10-01', '1', '10.50')], paging: { next: 'https://graph.facebook.com/v25.0/act_1/insights?after=abc' } } },
    { body: { data: [row('2026-10-02', '1', '3')] } },
  ])
  const result = await fetchCampaignSpend({ accountId: 'act_1', since: '2026-10-01', until: '2026-10-07', token: 'tok', fetchImpl })
  assert.ok(result.ok)
  assert.deepEqual(result.rows.map((r) => [r.spend_date, r.spend_minor, r.currency, r.clicks]), [['2026-10-01', 1050, 'EUR', 25], ['2026-10-02', 300, 'EUR', 25]])
  assert.equal(calls.length, 3)
  assert.ok(calls.every((c) => c.auth === 'Bearer tok'))
  assert.ok(calls.every((c) => !c.url.includes('access_token')))
  assert.match(decodeURIComponent(calls[1].url), /level=campaign/)
  assert.match(decodeURIComponent(calls[1].url), /"since":"2026-10-01","until":"2026-10-07"/)
})

test('a next page on another host is not followed, so the token never leaves Meta', async () => {
  const { calls, fetchImpl } = fakeMeta([
    { body: { data: [row('2026-10-01', '1', '1')], paging: { next: 'https://evil.example/steal' } } },
  ])
  const result = await fetchCampaignSpend({ accountId: 'act_1', since: '2026-10-01', until: '2026-10-01', token: 'tok', fetchImpl })
  assert.ok(result.ok)
  assert.equal(calls.length, 2)
})

test('Meta\'s error code is kept, its message is not', async () => {
  const { fetchImpl } = fakeMeta([], undefined)
  const expired = (async () =>
    new Response(JSON.stringify({ error: { code: 190, message: 'Error validating access token: secret detail' } }), { status: 400 })) as unknown as typeof fetch
  assert.deepEqual(await fetchCampaignSpend({ accountId: 'act_1', since: 'a', until: 'b', token: 'tok', fetchImpl: expired }), { ok: false, errorCode: '190' })
  assert.deepEqual(await fetchCampaignSpend({ accountId: 'act_1', since: 'a', until: 'b', token: undefined, fetchImpl }), { ok: false, errorCode: 'no_token' })
})

test('a row that cannot be read exactly fails the sync instead of storing a guess', async () => {
  const { fetchImpl } = fakeMeta([{ body: { data: [row('2026-10-01', '1', 'abc')] } }])
  assert.deepEqual(await fetchCampaignSpend({ accountId: 'act_1', since: 'a', until: 'b', token: 'tok', fetchImpl }), { ok: false, errorCode: 'unreadable_row' })
})

test('an ad account billed in a zero-decimal currency is refused, not mis-stored', async () => {
  const { fetchImpl } = fakeMeta([], { currency: 'JPY' })
  assert.deepEqual(await fetchCampaignSpend({ accountId: 'act_1', since: 'a', until: 'b', token: 'tok', fetchImpl }), { ok: false, errorCode: 'unsupported_currency' })
})

// ------------------------------------------------------------------- sync

function memoryStore(failUpsert = false) {
  const upserts: unknown[][] = []
  const syncs: Array<Record<string, unknown>> = []
  const store: SpendStore = {
    async upsert(_org, _account, rows) {
      if (failUpsert) throw new Error('db down')
      upserts.push(rows)
    },
    async recordSync(entry) {
      syncs.push(entry)
    },
  }
  return { store, upserts, syncs }
}

const reportingOrg = { id: 'org-1', slug: 'clinic', meta_ad_account_id: 'act_1' }

test('a successful sync stores the rows and records how many', async () => {
  const { store, upserts, syncs } = memoryStore()
  const { fetchImpl } = fakeMeta([{ body: { data: [row('2026-10-01', '1', '1'), row('2026-10-01', '2', '2')] } }])
  const outcome = await syncOrganizationSpend({ store, organization: reportingOrg, since: 'a', until: 'b', token: 'tok', fetchImpl })
  assert.deepEqual(outcome, { status: 'ok', rows: 2 })
  assert.equal(upserts.length, 1)
  assert.equal(syncs[0].status, 'ok')
  assert.equal(syncs[0].account_currency, 'EUR')
})

test('a failed fetch records the failure and leaves stored spend alone', async () => {
  const { store, upserts, syncs } = memoryStore()
  const outcome = await syncOrganizationSpend({ store, organization: reportingOrg, since: 'a', until: 'b', token: undefined })
  assert.deepEqual(outcome, { status: 'failed', errorCode: 'no_token' })
  assert.equal(upserts.length, 0)
  assert.deepEqual([syncs[0].status, syncs[0].error_code], ['failed', 'no_token'])
})

test('a failed write is recorded as a failure, not as a sync', async () => {
  const { store, syncs } = memoryStore(true)
  const { fetchImpl } = fakeMeta([{ body: { data: [row('2026-10-01', '1', '1')] } }])
  const outcome = await syncOrganizationSpend({ store, organization: reportingOrg, since: 'a', until: 'b', token: 'tok', fetchImpl })
  assert.deepEqual(outcome, { status: 'failed', errorCode: 'store' })
  assert.equal(syncs[0].status, 'failed')
})

// ----------------------------------------------------------------- report

const october = () =>
  buildMonthlyReport({
    month: '2026-10',
    currency: 'EUR',
    spend: [
      { campaign_id: 'A', campaign_name: 'Invisalign', currency: 'EUR', spend_minor: 80000, impressions: 1, clicks: 1 },
      { campaign_id: 'B', campaign_name: 'Implants', currency: 'EUR', spend_minor: 40000, impressions: 1, clicks: 1 },
    ],
    cohort: [
      { campaign_id: 'A', leads: 40, qualified: 14, booked: 8, attended: 6, won: 2, revenue_minor: 700000 },
      { campaign_id: 'B', leads: 20, qualified: 6, booked: 2, attended: 2, won: 1, revenue_minor: 240000 },
      { campaign_id: null, leads: 4, qualified: 2, booked: 1, attended: 0, won: 0, revenue_minor: 0 },
    ],
  })

test('the report merges spend and outcomes per campaign, with "no campaign" last', () => {
  const r = october()
  assert.deepEqual(r.lines.map((l) => l.campaign_id), ['A', 'B', null])
  assert.equal(r.total.leads, 64)
  assert.equal(r.total.attended, 8)
  assert.equal(r.total.comparableSpendMinor, 120000)
  assert.equal(costPer(r.total, r.total.attended), 15000)
  assert.equal(costPer(r.lines[2], 4), null) // no spend, no cost
  assert.equal(r.returnOnSpend, 940000 / 120000)
  assert.equal(topCampaignByAttended(r)?.campaign_id, 'A')
})

test('a campaign with spend but no enquiries still appears, at zero', () => {
  const r = buildMonthlyReport({
    month: '2026-10',
    currency: 'EUR',
    spend: [{ campaign_id: 'C', campaign_name: 'Awareness', currency: 'EUR', spend_minor: 5000, impressions: 1, clicks: 1 }],
    cohort: [],
  })
  assert.equal(r.lines[0].leads, 0)
  assert.equal(costPer(r.lines[0], 0), null)
})

test('spend billed in another currency withholds every cost and the return', () => {
  const r = buildMonthlyReport({
    month: '2026-10',
    currency: 'EUR',
    spend: [{ campaign_id: 'A', campaign_name: 'x', currency: 'GBP', spend_minor: 1000, impressions: 1, clicks: 1 }],
    cohort: [{ campaign_id: 'A', leads: 2, qualified: 1, booked: 1, attended: 1, won: 1, revenue_minor: 5000 }],
  })
  assert.equal(r.currencyMismatch, true)
  assert.equal(costPer(r.total, 2), null)
  assert.equal(r.returnOnSpend, null)
  assert.deepEqual(r.total.spend, [{ currency: 'GBP', minor: 1000 }])
})

// ------------------------------------------------------------------ email

const org: OrgForReport = {
  id: 'org-1',
  slug: 'diamond',
  name: 'Diamond Clinic',
  locale: 'bg',
  currency: 'EUR',
  timezone: 'Europe/Sofia',
  report_email: 'owner@example.bg',
  meta_ad_account_id: 'act_1',
}

test('the email carries the totals, the best campaign and a link - and nothing about any patient', () => {
  const mail = buildMonthlyReportEmail({ organization: org, report: october(), asOf: '2026-11-09', baseUrl: 'https://app.example/' })
  assert.match(mail.subject, /октомври 2026/)
  assert.match(mail.text, /Запитвания: 64/)
  assert.match(mail.text, /Явили се: 8/)
  assert.match(mail.text, /Цена \/ явил се: 150,00/)
  assert.match(mail.text, /„Invisalign“ \(6\)/)
  assert.match(mail.text, /https:\/\/app\.example\/o\/diamond\/report\?month=2026-10/)
  assert.ok(!mail.html.includes('<table'))
})

test('the email withholds cost per patient when the currencies differ', () => {
  const report: MonthlyReport = buildMonthlyReport({
    month: '2026-10',
    currency: 'EUR',
    spend: [{ campaign_id: 'A', campaign_name: 'x', currency: 'GBP', spend_minor: 1000, impressions: 1, clicks: 1 }],
    cohort: [{ campaign_id: 'A', leads: 2, qualified: 1, booked: 1, attended: 1, won: 0, revenue_minor: 0 }],
  })
  const mail = buildMonthlyReportEmail({ organization: org, report, asOf: '2026-11-09', baseUrl: '' })
  assert.ok(!mail.text.includes('Цена / явил се'))
  assert.match(mail.text, /GBP/)
})

function sendStore() {
  const claimed = new Set<string>()
  const store: ReportSendStore = {
    async claim(id, month) {
      const key = `${id}:${month}`
      if (claimed.has(key)) return false
      claimed.add(key)
      return true
    },
    async release(id, month) {
      claimed.delete(`${id}:${month}`)
    },
  }
  return { store, claimed }
}

const at = (iso: string) => new Date(iso)
const loadReport = async () => october()

test('nothing is sent before the 9th or after the 15th', async () => {
  const { store } = sendStore()
  const send = async () => 'sent' as const
  assert.equal(await sendMonthlyReportIfDue({ store, organization: org, now: at('2026-11-08T08:00:00Z'), loadReport, baseUrl: '', send }), 'not_due')
  assert.equal(await sendMonthlyReportIfDue({ store, organization: org, now: at('2026-11-16T08:00:00Z'), loadReport, baseUrl: '', send }), 'not_due')
})

test('on the 9th last month\'s report is sent once, to the one recipient', async () => {
  const { store, claimed } = sendStore()
  const sent: string[] = []
  const send = async (args: { to: string }) => {
    sent.push(args.to)
    return 'sent' as const
  }
  const now = at('2026-11-09T08:00:00Z')
  assert.equal(await sendMonthlyReportIfDue({ store, organization: org, now, loadReport, baseUrl: '', send }), 'sent')
  assert.equal(await sendMonthlyReportIfDue({ store, organization: org, now, loadReport, baseUrl: '', send }), 'already_sent')
  assert.deepEqual(sent, ['owner@example.bg'])
  assert.ok(claimed.has('org-1:2026-10'))
})

test('a failed send hands the claim back so the next day retries', async () => {
  const { store, claimed } = sendStore()
  const result = await sendMonthlyReportIfDue({
    store,
    organization: org,
    now: at('2026-11-09T08:00:00Z'),
    loadReport,
    baseUrl: '',
    send: async () => 'failed' as const,
  })
  assert.equal(result, 'failed')
  assert.equal(claimed.size, 0)
})

test('no recipient or no ad account means no email', async () => {
  const { store } = sendStore()
  const now = at('2026-11-09T08:00:00Z')
  assert.equal(await sendMonthlyReportIfDue({ store, organization: { ...org, report_email: null }, now, loadReport, baseUrl: '' }), 'no_recipient')
  assert.equal(await sendMonthlyReportIfDue({ store, organization: { ...org, meta_ad_account_id: null }, now, loadReport, baseUrl: '' }), 'not_reporting')
})

// --------------------------------------------------------------- settings

function settingsForm(extra: Record<string, string> = {}) {
  const form = new FormData()
  const fields = { client_type: 'lead_generation', industry: 'dental', locale: 'bg', default_phone_country: 'BG', currency: 'EUR', timezone: 'Europe/Sofia', ...extra }
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  return form
}

test('the ad account accepts the number as pasted from Ads Manager', () => {
  assert.equal(organizationSettings(settingsForm()).meta_ad_account_id, null)
  assert.equal(organizationSettings(settingsForm({ meta_ad_account_id: ' 1427308582653753 ' })).meta_ad_account_id, 'act_1427308582653753')
  assert.equal(organizationSettings(settingsForm({ meta_ad_account_id: 'act_1427308582653753' })).meta_ad_account_id, 'act_1427308582653753')
  assert.throws(() => organizationSettings(settingsForm({ meta_ad_account_id: 'Diamond Dental' })))
  assert.equal(organizationSettings(settingsForm({ report_email: 'owner@example.bg' })).report_email, 'owner@example.bg')
  assert.throws(() => organizationSettings(settingsForm({ report_email: 'a@b.bg, c@d.bg' })))
})

// ------------------------------------------------------------- cron auth

test('both scheduled reporting routes refuse a request without the cron secret', async () => {
  const previous = process.env.CRON_SECRET
  process.env.CRON_SECRET = 'expected'
  try {
    const req = { headers: new Headers({ authorization: 'Bearer wrong' }) } as NextRequest
    assert.equal((await syncSpendGET(req)).status, 401)
    assert.equal((await monthlyReportGET(req)).status, 401)
  } finally {
    process.env.CRON_SECRET = previous
  }
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { DRAFT_ISSUES, OUTLINE, TOPICS } from '../lib/newsletter/content.ts'
import {
  METRIC_DEFINITIONS,
  dateRange,
  decide,
  fortnightlyDue,
  APPROVAL_KIND_LABELS,
  checkLabel,
  checkState,
  growth,
  issueActions,
  nextFreeSlot,
  nextSlot,
  previousRange,
  rate,
  sendBlockers,
  showRate,
  totals,
  weeklyTrend,
  type DeliveryRow,
  type IssueRow,
  type NewsletterSettings,
  type SubscriberState,
} from '../lib/newsletter/domain.ts'
import { dispatchDue, dispatchIssue, project, recordProviderEvent, resendEvent, setFrequencyByToken, tally, unsubscribeByToken, type DispatchContext } from '../lib/newsletter/dispatch.ts'
import { newsletterProvider, resendRequest, type NewsletterMessage, type NewsletterProvider } from '../lib/newsletter/provider.ts'
import { SAMPLE_VALUES, renderIssue, textErrors } from '../lib/newsletter/render.ts'
import {
  NewsletterError,
  addSubscriber,
  adoptMaster,
  approveIssue,
  cancelIssue,
  disapproveIssue,
  eraseSubscriber,
  getIssue,
  getSubscriber,
  importLeadsForReview,
  listMasters,
  listSubscribers,
  pauseIssue,
  resubscribe,
  resumeIssue,
  saveClinicSettings,
  saveIssueText,
  saveMaster,
  scheduleIssue,
  seedLibrary,
  setMasterStatus,
  stopSubscriber,
  takeUpIssue,
  type Actor,
} from '../lib/newsletter/service.ts'
import { NOW, at, clinic, database, followupClient, lead, rows, user, type Clinic } from './followup-harness.mts'

type Database = Awaited<ReturnType<typeof database>>

// ---------------------------------------------------------------- rules, with no database
const subscriber = (o: Partial<SubscriberState> = {}): SubscriberState => ({
  id: 's1',
  organization_id: 'o1',
  lead_id: null,
  email_normalized: 'maria@example.test',
  email_hash: '00'.repeat(32),
  first_name: 'Мария',
  locale: 'bg',
  frequency: 'weekly',
  source: 'form',
  created_at: NOW,
  permission: 'opt_in',
  permission_source: 'form',
  permission_evidence: 'Отбелязано поле във въпросника',
  permission_at: NOW,
  suppression: null,
  suppressed_at: null,
  do_not_contact: false,
  status: 'subscribed',
  ...o,
})
const TUESDAY = '2026-11-24T08:00:00.000Z'
const issueAt = { locale: 'bg' as const, send_at: TUESDAY }

test('a person is written to because a permission is on file, and for no other reason', () => {
  assert.deepEqual(decide(subscriber(), issueAt, false), { eligible: true, reason: 'eligible' })
  // A basis someone documented in place of the person's own request is kept on file and sends nothing.
  assert.deepEqual(decide(subscriber({ permission: 'legal_basis_documented' }), issueAt, false), { eligible: false, reason: 'needs_opt_in' })
  // A questionnaire on file, the box not ticked: on the list for review, written to by nobody.
  assert.deepEqual(decide(subscriber({ permission: 'review_required', status: 'review_required' }), issueAt, false), { eligible: false, reason: 'no_permission' })
  assert.deepEqual(decide(subscriber({ permission: null }), issueAt, false), { eligible: false, reason: 'no_permission' })
  // The rule has no argument for a lead's status at all: lost, booked or in treatment cannot change it.
  assert.equal(decide.length, 3)
})

test('every stop wins over a permission, and the strongest reason is the one shown', () => {
  const stopped = (o: Partial<SubscriberState>) => decide(subscriber(o), issueAt, false).reason
  assert.equal(stopped({ suppression: 'unsubscribed' }), 'unsubscribed')
  assert.equal(stopped({ permission: 'withdrawn' }), 'unsubscribed')
  assert.equal(stopped({ suppression: 'hard_bounce' }), 'hard_bounce')
  assert.equal(stopped({ suppression: 'complaint', do_not_contact: true }), 'complaint')
  assert.equal(stopped({ suppression: 'manual' }), 'manual_stop')
  assert.equal(stopped({ do_not_contact: true }), 'do_not_contact')
  assert.equal(stopped({ email_normalized: 'not-an-address' }), 'invalid_email')
  assert.equal(stopped({ locale: 'en' }), 'other_language')
  assert.equal(stopped({ frequency: 'paused' }), 'paused_by_subscriber')
  assert.equal(decide(subscriber(), issueAt, true).reason, 'already_sent')
})

test('a fortnightly subscriber is due every other week, and the answer for a week never changes', () => {
  const even = '00'.repeat(32)
  const odd = '01'.repeat(32)
  const weeks = [0, 7, 14, 21].map((days) => at(days, TUESDAY))
  assert.deepEqual(weeks.map((w) => fortnightlyDue(even, w)), weeks.map((w) => !fortnightlyDue(odd, w)), 'the two halves alternate')
  assert.notEqual(fortnightlyDue(even, weeks[0]), fortnightlyDue(even, weeks[1]))
  assert.equal(fortnightlyDue(even, weeks[0]), fortnightlyDue(even, weeks[2]))
  assert.equal(fortnightlyDue(even, weeks[0]), fortnightlyDue(even, at(1, weeks[0])), 'the same answer all week')
  const due = weeks.find((w) => fortnightlyDue(even, w))!
  assert.equal(decide(subscriber({ frequency: 'fortnightly', email_hash: odd }), { locale: 'bg', send_at: due }, false).reason, 'fortnightly_off_week')
})

test('“Tuesday at ten in Sofia” keeps the wall clock across daylight saving', () => {
  // Winter: Sofia is UTC+2.
  assert.equal(nextSlot('2026-11-23T10:00:00.000Z', 2, 600, 'Europe/Sofia'), '2026-11-24T08:00:00.000Z')
  // The slot has just passed: the next one is a week later, not today.
  assert.equal(nextSlot('2026-11-24T08:00:00.000Z', 2, 600, 'Europe/Sofia'), '2026-12-01T08:00:00.000Z')
  // The clocks go forward on Sunday 28 March 2027: the Tuesday after is UTC+3.
  assert.equal(nextSlot('2027-03-24T12:00:00.000Z', 2, 600, 'Europe/Sofia'), '2027-03-30T07:00:00.000Z')
  // And back on Sunday 31 October 2027.
  assert.equal(nextSlot('2027-10-27T12:00:00.000Z', 2, 600, 'Europe/Sofia'), '2027-11-02T08:00:00.000Z')
  // A clinic in another zone gets its own clock.
  assert.equal(nextSlot('2026-11-23T10:00:00.000Z', 2, 600, 'Europe/London'), '2026-11-24T10:00:00.000Z')
  // An unscheduled issue is offered the first week nothing else holds.
  const now = '2026-11-23T10:00:00.000Z'
  assert.equal(nextFreeSlot(now, 2, 600, 'Europe/Sofia', []), '2026-11-24T08:00:00.000Z')
  assert.equal(nextFreeSlot(now, 2, 600, 'Europe/Sofia', ['2026-11-24T08:00:00.000Z', null, '2026-12-01T08:00:00.000Z']), '2026-12-08T08:00:00.000Z')
  assert.equal(nextFreeSlot(now, 2, 600, 'Europe/Sofia', ['2026-11-26T08:00:00.000Z']), '2026-11-24T08:00:00.000Z', 'an issue on another day does not hold the slot')
})

const text = { subject: 'Защо кървят венците? — {{clinic.name}}', preview: 'Кратко обяснение', intro: 'Здравейте, {{patient.first_name}},', body: '## Причина\n\nПлака по ръба на венеца.\n\n- Мека четка\n- **Всеки ден**', sources: [{ label: 'За проверка', note: 'вътрешна бележка', internal: true }], disclaimer: 'Общообразователна информация.', signoff: 'Поздрави,\nЕкипът на {{clinic.name}}\n{{clinic.phone}}\n{{clinic.website_url}}' }
const dress = { clinicName: 'Клиника Пример', locale: 'bg' as const, address: 'София, ул. Примерна 1' }

test('an issue renders with the clinic’s details, and the footer with the way out is always there', () => {
  const r = renderIssue(text, { ...SAMPLE_VALUES, 'patient.first_name': 'Иван', 'clinic.name': 'Клиника Пример', 'unsubscribe.url': 'https://app.example.test/n/abc' }, dress)
  assert.deepEqual(r.missing, [])
  assert.equal(r.subject, 'Защо кървят венците? — Клиника Пример')
  assert.match(r.text, /^Здравейте, Иван,/)
  assert.match(r.html, /<h2[^>]*>Причина<\/h2>/)
  assert.match(r.html, /<li>Мека четка<\/li><li><strong>Всеки ден<\/strong><\/li>/)
  assert.match(r.html, /href="https:\/\/app\.example\.test\/n\/abc"/)
  assert.match(r.text, /Отписване: https:\/\/app\.example\.test\/n\/abc/)
  assert.match(r.text, /защото сте се абонирали за бюлетина на Клиника Пример/)
  assert.doesNotMatch(r.html + r.text, /вътрешна бележка|За проверка/, 'a reviewer’s note never reaches a patient')
})

test('a missing name is written around; a missing optional detail drops its line; no way out means no send', () => {
  const r = renderIssue(text, { 'clinic.name': 'Клиника Пример', 'unsubscribe.url': 'https://app.example.test/n/abc' }, dress)
  assert.match(r.text, /^Здравейте,\n/)
  assert.doesNotMatch(r.text, /\{\{|\n\n\n/)
  assert.match(r.text, /Екипът на Клиника Пример\n\nОбщообразователна/, 'the telephone and website lines are left out, not left empty')
  assert.deepEqual(r.missing, [])
  assert.deepEqual(renderIssue(text, { 'clinic.name': 'Клиника Пример' }, dress).missing, ['unsubscribe.url'])
  assert.deepEqual(renderIssue(text, { 'clinic.name': 'К', 'unsubscribe.url': 'http://not-https.example.test/x' }, dress).missing, ['unsubscribe.url'])
})

test('nothing a person typed can become markup, and wording with HTML, a raw address or an unknown tag is refused', () => {
  const r = renderIssue(text, { 'patient.first_name': '<img src=x onerror=alert(1)>', 'clinic.name': 'A & B "Дент"', 'unsubscribe.url': 'https://app.example.test/n/abc' }, { ...dress, clinicName: 'A & B "Дент"' })
  assert.doesNotMatch(r.html, /<img/)
  assert.match(r.html, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.match(r.html, /A &amp; B &quot;Дент&quot;/)
  assert.equal(textErrors('Здравейте, {{patient.first_name}}').length, 0)
  assert.equal(textErrors('<b>Здравейте</b>').length, 1)
  assert.equal(textErrors('Вижте https://example.test').length, 1)
  assert.equal(textErrors('{{patient.diagnosis}}').length, 1)
  assert.equal(textErrors('{{clinic.name').length, 1)
})

test('the starting library: twelve drafts that render cleanly, and a year of fifty-two topics', () => {
  assert.equal(DRAFT_ISSUES.length, 12)
  assert.deepEqual(DRAFT_ISSUES.map((d) => d.number), [...Array(12).keys()].map((i) => i + 1))
  for (const d of DRAFT_ISSUES) {
    assert.ok(TOPICS[d.topic], d.key)
    assert.deepEqual(textErrors(`${d.subject}\n${d.preview}\n${d.body}`), [], d.key)
    assert.ok(d.review.length > 0, `${d.key} tells the reviewer what to check`)
    const r = renderIssue({ subject: d.subject, preview: d.preview, intro: '', body: d.body, sources: [], disclaimer: '', signoff: '' }, SAMPLE_VALUES, dress)
    assert.deepEqual(r.missing, [], d.key)
    // No treatment or condition is named where a lock screen would show it next to a person's name.
    assert.doesNotMatch(d.subject, /\{\{/, d.key)
  }
  assert.equal(OUTLINE.length, 52)
  assert.deepEqual(OUTLINE.map((o) => o.week), [...Array(52).keys()].map((i) => i + 1))
  assert.equal(new Set(OUTLINE.map((o) => o.title)).size, 52)
  assert.ok(OUTLINE.every((o) => TOPICS[o.topic]))
})

const delivery = (o: Partial<DeliveryRow> = {}): DeliveryRow => ({
  id: crypto.randomUUID(), organization_id: 'o1', issue_id: 'i1', subscriber_id: 's1', email_hash: 'h', to_address: 'a@example.test', issue_version: 1, from_address: 'x', subject: 's',
  status: 'accepted', provider: 'fake', provider_id: 'p', attempts: 1, failure: null, queued_at: TUESDAY, accepted_at: TUESDAY, delivered_at: null, bounced_at: null, complained_at: null,
  first_click_at: null, first_open_at: null, unsubscribed_at: null, ...o,
})

test('accepted is not delivered; a rate shows what it is a share of; nothing to divide by is “no data”', () => {
  const none = totals([], { clickTracking: true })
  assert.equal(none.deliveryRate.pct, null)
  assert.equal(showRate(none.deliveryRate), '—')
  assert.equal(none.clickRate?.pct, null)

  const sent = [
    delivery({ status: 'delivered', delivered_at: TUESDAY, first_click_at: TUESDAY, first_open_at: TUESDAY }),
    delivery({ status: 'delivered', delivered_at: TUESDAY, unsubscribed_at: TUESDAY }),
    delivery({ status: 'accepted' }),
    delivery({ status: 'bounced', bounced_at: TUESDAY }),
    delivery({ status: 'failed', accepted_at: null, attempts: 3 }),
    delivery({ status: 'queued', accepted_at: null, attempts: 0 }),
  ]
  const t = totals(sent, { clickTracking: true })
  assert.deepEqual([t.intended, t.attempted, t.accepted, t.delivered, t.bounced, t.failed, t.unsubscribed, t.clickers, t.openers], [6, 5, 4, 2, 1, 1, 1, 1, 1])
  assert.deepEqual(t.deliveryRate, { n: 2, of: 4, pct: 50 })
  assert.equal(showRate(t.deliveryRate), '50% (2/4)')
  assert.deepEqual(t.clickRate, { n: 1, of: 2, pct: 50 })
  assert.deepEqual(t.unsubscribeRate, rate(1, 2))
  // Click tracking off: the figure is absent, never zero.
  const off = totals(sent, { clickTracking: false })
  assert.equal(off.clickers, null)
  assert.equal(off.clickRate, null)
  assert.ok(METRIC_DEFINITIONS.every((m) => m.text.bg.length > 20 && m.text.en.length > 20))
})

test('a period is whole days of the clinic’s calendar; growth counts people once', () => {
  const range = dateRange('2026-11-23T10:00:00.000Z', 'Europe/Sofia', { days: '7' })
  assert.deepEqual([range.from, range.to], ['2026-11-16T22:00:00.000Z', '2026-11-23T22:00:00.000Z'])
  assert.deepEqual(previousRange(range), { from: '2026-11-09T22:00:00.000Z', to: '2026-11-16T22:00:00.000Z' })
  const custom = dateRange(NOW, 'Europe/Sofia', { from: '2026-11-01', to: '2026-11-02' })
  assert.deepEqual([custom.from, custom.to], ['2026-10-31T22:00:00.000Z', '2026-11-02T22:00:00.000Z'])
  assert.equal(dateRange(NOW, 'Europe/Sofia', { from: '2026-11-05', to: '2026-11-01' }).label.en, 'Last 30 days', 'a backwards range falls back to the default')

  const g = growth(
    [
      { subscriber_id: 'a', event_type: 'opt_in', occurred_at: '2026-11-20T10:00:00.000Z', source: 'form' },
      { subscriber_id: 'a', event_type: 'opt_in', occurred_at: '2026-11-21T10:00:00.000Z', source: 'staff' },
      { subscriber_id: 'b', event_type: 'review_required', occurred_at: '2026-11-21T10:00:00.000Z' },
      { subscriber_id: 'c', event_type: 'opt_in', occurred_at: '2026-10-01T10:00:00.000Z' },
    ],
    [{ reason: 'unsubscribed', created_at: '2026-11-22T10:00:00.000Z' }, { reason: 'hard_bounce', created_at: '2026-11-22T10:00:00.000Z' }, { reason: 'unsubscribed', created_at: '2026-09-01T10:00:00.000Z' }],
    range,
  )
  assert.deepEqual(g, { added: 1, bySource: { form: 1 }, unsubscribed: 1, bounced: 1, complained: 0, net: -1 }, 'counted once, under the source of the first request')
  const trend = weeklyTrend([delivery({ queued_at: '2026-11-17T08:00:00.000Z', delivered_at: '2026-11-17T08:01:00.000Z' })], range, 'Europe/Sofia')
  assert.deepEqual(trend.map((w) => [w.week, w.delivered]), [['2026-11-16', 1], ['2026-11-23', 0]])
})

test('every switch stands on its own between an issue and anyone’s inbox - and approval is not one of them', () => {
  const settings: NewsletterSettings = { organization_id: 'o', enabled: true, sending_enabled: true, paused: false, sender_from: 'К <news@clinic.example.test>', sender_reply_to: null, sender_verified: true, weekday: 2, send_minutes: 600, approval_policy: 'clinic', delegation_note: null, click_tracking: false, brand: {} }
  const issue = { status: 'scheduled' as const, send_at: TUESDAY }
  const all = { issue, settings, globalPaused: false, envOn: true, providerReady: true }
  assert.deepEqual(sendBlockers(all), [], 'a scheduled issue is not held for being unchecked: silence approves it at its time')
  assert.deepEqual(sendBlockers({ ...all, envOn: false }), ['env_off'])
  assert.deepEqual(sendBlockers({ ...all, globalPaused: true }), ['global_paused'])
  assert.deepEqual(sendBlockers({ ...all, providerReady: false }), ['no_provider'])
  assert.deepEqual(sendBlockers({ ...all, settings: { ...settings, sending_enabled: false } }), ['sending_off'])
  assert.deepEqual(sendBlockers({ ...all, settings: { ...settings, paused: true } }), ['clinic_paused'])
  assert.deepEqual(sendBlockers({ ...all, settings: { ...settings, sender_verified: false } }), ['sender_unverified'])
  assert.deepEqual(sendBlockers({ ...all, settings: { ...settings, sender_from: null } }), ['no_sender'])
  // Disapproved, paused, cancelled or simply without a time: nothing to send.
  for (const status of ['disapproved', 'paused', 'cancelled', 'draft', 'approved'] as const) {
    assert.deepEqual(sendBlockers({ ...all, issue: { status, send_at: status === 'paused' ? TUESDAY : null } }), ['not_scheduled'], status)
  }
  assert.equal(sendBlockers({ ...all, settings: null }).length, 2)
})

test('the check state is its own fact, said in words wherever a status is shown', () => {
  const issue = (o: Partial<IssueRow>) => ({ status: 'scheduled', version: 3, approved_version: null, approval_kind: null, ...o }) as IssueRow
  assert.equal(checkState(issue({})), 'unchecked')
  assert.equal(checkState(issue({ approved_version: 2 })), 'unchecked', 'an approval of an earlier version is not an approval of this one')
  assert.equal(checkState(issue({ approved_version: 3, approval_kind: 'clinic' })), 'approved')
  assert.equal(checkState(issue({ status: 'disapproved' })), 'disapproved')
  // Before the fact: an unchecked scheduled issue says it will approve itself.
  assert.match(checkLabel(issue({})).en, /approved automatically at send time/)
  assert.match(checkLabel(issue({})).bg, /автоматично/)
  assert.match(checkLabel(issue({ status: 'draft' })).en, /^Unchecked$/)
  assert.match(checkLabel(issue({ approved_version: 3, approval_kind: 'martin' })).en, /by a person/)
  // After the fact: it says how it was approved.
  assert.match(checkLabel(issue({ status: 'sent', approved_version: 3, approval_kind: 'auto' })).en, /automatically/)
  assert.deepEqual(Object.keys(APPROVAL_KIND_LABELS).sort(), ['auto', 'clinic', 'delegated', 'martin'])
  const can = (o: Partial<IssueRow>) => issueActions(issue(o))
  assert.deepEqual([can({}).approve, can({}).disapprove, can({}).schedule, can({}).takeUp], [true, true, true, false])
  assert.deepEqual([can({ approved_version: 3 }).approve, can({ approved_version: 3 }).disapprove], [false, true])
  assert.deepEqual([can({ status: 'disapproved' }).approve, can({ status: 'disapproved' }).takeUp, can({ status: 'disapproved' }).schedule], [false, true, false])
  assert.deepEqual([can({ status: 'sent', approved_version: 3 }).disapprove, can({ status: 'sent', approved_version: 3 }).edit], [false, false])
})

test('the provider exists only with the flag exactly "true" and a key; it sends one person at a time with their own way out', async () => {
  const keep = { flag: process.env.NEWSLETTER_SENDING, key: process.env.RESEND_API_KEY, own: process.env.NEWSLETTER_RESEND_API_KEY }
  const set = (flag?: string, key?: string) => {
    for (const [name, value] of [['NEWSLETTER_SENDING', flag], ['RESEND_API_KEY', key], ['NEWSLETTER_RESEND_API_KEY', undefined]] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
  const calls: { url: string; init: RequestInit }[] = []
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response(JSON.stringify({ id: 're_test_1' }), { status: 200 })
  }) as unknown as typeof fetch
  const message: NewsletterMessage = {
    to: 'maria@example.test', from: 'Клиника <news@clinic.example.test>', reply_to: 'office@clinic.example.test', subject: 'Тема', html: '<p>Здравейте</p>', text: 'Здравейте',
    unsubscribe_url: 'https://app.example.test/n/abc', one_click_url: 'https://app.example.test/api/v1/newsletter/unsubscribe/abc',
  }
  try {
    set(undefined, 're_test_key')
    assert.equal(newsletterProvider(fake), null, 'unset is off')
    for (const flag of ['1', 'TRUE', 'yes', ' true']) {
      set(flag, 're_test_key')
      assert.equal(newsletterProvider(fake), null, `"${flag}" is off`)
    }
    set('true', undefined)
    assert.equal(newsletterProvider(fake), null, 'no key, no provider')

    set('true', 're_test_key')
    const provider = newsletterProvider(fake)!
    assert.deepEqual(await provider.send(message, 'nl:issue:hash'), { provider_id: 're_test_1' })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://api.resend.com/emails', 'the send API, never Broadcasts or contacts')
    const headers = calls[0].init.headers as Record<string, string>
    assert.equal(headers['Idempotency-Key'], 'nl:issue:hash')
    const body = JSON.parse(String(calls[0].init.body))
    assert.deepEqual(body.to, ['maria@example.test'], 'one recipient per request')
    assert.deepEqual(body.headers, { 'List-Unsubscribe': '<https://app.example.test/api/v1/newsletter/unsubscribe/abc>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' })
    assert.deepEqual([body.from, body.reply_to], ['Клиника <news@clinic.example.test>', 'office@clinic.example.test'])
    assert.deepEqual(Object.keys(resendRequest(message)).sort(), ['from', 'headers', 'html', 'reply_to', 'subject', 'text', 'to'], 'nothing else is handed over: no audience, segment, topic or contact')

    // Not accepted is an error, so the delivery is retried and never marked accepted.
    const refuse = (async () => new Response('{}', { status: 429 })) as unknown as typeof fetch
    await assert.rejects(newsletterProvider(refuse)!.send(message, 'k'), /resend responded 429/)
  } finally {
    set(keep.flag, keep.key)
    if (keep.own !== undefined) process.env.NEWSLETTER_RESEND_API_KEY = keep.own
  }
})

test('provider callbacks are mapped by what they mean; a temporary bounce is not a bounce', () => {
  const event = (type: string, extra: object = {}) => resendEvent({ type, created_at: '2026-11-24T08:01:00.000Z', data: { email_id: 'p1', ...extra } }, 'evt_1')
  assert.deepEqual(event('email.delivered'), { event_id: 'evt_1', provider_id: 'p1', type: 'delivered', occurred_at: '2026-11-24T08:01:00.000Z' })
  assert.equal(event('email.bounced', { bounce: { type: 'Permanent' } })?.type, 'bounced')
  assert.equal(event('email.bounced', { bounce: { type: 'Temporary' } })?.type, 'soft_bounced')
  assert.equal(event('email.complained')?.type, 'complained')
  assert.equal(event('email.sent'), null)
  assert.equal(resendEvent({ type: 'email.delivered', data: { email_id: 'p1' } }, null), null, 'no event id, nothing to de-duplicate on')
})

// ---------------------------------------------------------------- on the real migrations
class FakeNewsletterProvider implements NewsletterProvider {
  id = 'fake'
  sent = new Map<string, { provider_id: string; message: NewsletterMessage }>()
  calls = 0
  failNext = 0
  async send(message: NewsletterMessage, key: string) {
    this.calls++
    const had = this.sent.get(key)
    if (had) return { provider_id: had.provider_id }
    if (this.failNext > 0) {
      this.failNext--
      throw new Error('the provider did not answer in time')
    }
    const provider_id = `nl_${crypto.randomUUID()}`
    this.sent.set(key, { provider_id, message })
    return { provider_id }
  }
  to() { return [...this.sent.values()].map((s) => s.message.to).sort() }
}

interface World {
  db: Database
  admin: string
  service: ReturnType<typeof followupClient>
  provider: FakeNewsletterProvider
  ctx: (now?: string) => DispatchContext
}

let libraryReady = false
async function world(): Promise<World> {
  const db = await database()
  const admin = await user(db, true)
  if (!libraryReady) {
    await seedLibrary(followupClient(db, admin), { userId: admin, source: 'agency' })
    libraryReady = true
  }
  await db.query(`update public.newsletter_global set sending_paused = false`)
  const provider = new FakeNewsletterProvider()
  return { db, admin, service: followupClient(db), provider, ctx: (now = TUESDAY) => ({ now, provider, envOn: true, baseUrl: 'https://app.example.test' }) }
}

/** A clinic with the module on and, unless told otherwise, everything a send needs on its side. */
async function nlClinic(db: Database, o: { sending?: boolean; verified?: boolean } = {}): Promise<Clinic> {
  const c = await clinic(db, { module: false })
  await db.query(
    `insert into public.newsletter_settings (organization_id, enabled, sending_enabled, sender_from, sender_reply_to, sender_verified, brand)
     values ($1, true, $2, $3, $4, $5, $6)
     on conflict (organization_id) do update set enabled = true, sending_enabled = excluded.sending_enabled, sender_from = excluded.sender_from,
       sender_reply_to = excluded.sender_reply_to, sender_verified = excluded.sender_verified, brand = excluded.brand`,
    [c.id, o.sending ?? true, `Клиника <news@${c.slug}.example.test>`, `office@${c.slug}.example.test`, o.verified ?? true, JSON.stringify({ phone: '+359 2 000 0000', website: 'https://clinic.example.test', address: 'София, ул. Примерна 1' })],
  )
  return c
}

const staff = (c: Clinic, who: 'owner' | 'reception' = 'reception'): Actor => ({ userId: c[who], source: 'staff' })
const EVIDENCE = 'Отбелязано поле „Искам да получавам бюлетина“ във формата на сайта, 12.11.2026'
let people = 0
const optIn = (db: Database, c: Clinic, email = `person${++people}@example.test`, o: { first_name?: string; lead_id?: string } = {}) =>
  addSubscriber(followupClient(db, c.reception), c.id, { email, first_name: o.first_name ?? 'Мария', lead_id: o.lead_id, permission: 'opt_in', evidence: EVIDENCE, source: 'form', consent_text_version: 'v1' }, staff(c))

/** The first library article, reviewed, adopted by the clinic, approved by its owner and scheduled for Tuesday. */
/**
 * A library article handed to the clinic and scheduled for Tuesday. By default
 * the clinic's owner has approved it; `{ approve: false }` leaves it as it
 * arrives - unchecked - which is the case silence is supposed to cover.
 */
async function scheduled(w: World, c: Clinic, n = 0, o: { approve?: boolean } = {}): Promise<IssueRow> {
  const adminDb = followupClient(w.db, w.admin)
  const master = (await listMasters(adminDb))[n]
  const owner = followupClient(w.db, c.owner)
  const id = await adoptMaster(owner, c.id, master.id, staff(c, 'owner'))
  const issue = await getIssue(owner, c.id, id)
  if (o.approve !== false) await approveIssue(owner, c.id, id, issue.version, staff(c, 'owner'))
  await scheduleIssue(owner, c.id, id, '2026-11-24T10:00', staff(c, 'owner'), NOW)
  return getIssue(owner, c.id, id)
}

const refused = async (work: Promise<unknown>) => assert.rejects(work, (e: unknown) => e instanceof NewsletterError || /\(42501\)/.test((e as Error).message))

test('every newsletter table has row level security, and nothing is granted to an anonymous visitor', async () => {
  const { db } = await world()
  const tables = await rows<{ relname: string; relrowsecurity: boolean }>(db, `select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'newsletter%' order by 1`)
  assert.equal(tables.length, 12)
  assert.ok(tables.every((t) => t.relrowsecurity), tables.filter((t) => !t.relrowsecurity).map((t) => t.relname).join())
  const anon = await rows(db, `select table_name from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'public' and table_name like 'newsletter%'`)
  assert.deepEqual(anon, [])
  // Evidence, the audit trail, deliveries and decisions cannot be edited by a signed-in user at all.
  const editable = await rows<{ table_name: string }>(db, `select distinct table_name from information_schema.role_table_grants where grantee = 'authenticated' and table_schema = 'public' and privilege_type in ('UPDATE', 'DELETE') and table_name like 'newsletter%' order by 1`)
  assert.deepEqual(editable.map((t) => t.table_name), ['newsletter_agency_assignments', 'newsletter_global', 'newsletter_issues', 'newsletter_master_issues', 'newsletter_settings', 'newsletter_subscribers', 'newsletter_suppressions'])
})

test('one clinic cannot read or change another clinic’s list, issues, activity or settings', async () => {
  const w = await world()
  const a = await nlClinic(w.db)
  const b = await nlClinic(w.db)
  const { id } = await optIn(w.db, a, 'shared.person@example.test')
  const issue = await scheduled(w, a)
  await dispatchIssue(w.service, issue, w.ctx())

  const other = followupClient(w.db, b.owner)
  for (const table of ['newsletter_subscribers', 'newsletter_subscriber_state', 'newsletter_permission_events', 'newsletter_suppressions', 'newsletter_issues', 'newsletter_recipient_decisions', 'newsletter_deliveries', 'newsletter_audit_events', 'newsletter_settings']) {
    const { data, error } = await other.from(table).select('*').eq('organization_id', a.id)
    assert.equal(error, null, table)
    assert.deepEqual(data, [], `${table} of another clinic reads as empty`)
  }
  assert.deepEqual((await other.from('newsletter_master_issues').select('*')).data, [], 'the library is not a clinic’s to read')
  await refused(addSubscriber(other, a.id, { email: 'intruder@example.test', permission: 'opt_in', evidence: EVIDENCE, source: 'staff' }, staff(b, 'owner')))
  await refused(stopSubscriber(other, a.id, id, 'manual', staff(b, 'owner')))
  await refused(pauseIssue(other, a.id, issue.id, staff(b, 'owner')))
  await refused(saveClinicSettings(other, a.id, { paused: true }, staff(b, 'owner')))
  assert.equal((await getSubscriber(followupClient(w.db, a.owner), a.id, id)).status, 'subscribed')
})

test('agency staff see a clinic’s people only when assigned to it; across clinics they get counts', async () => {
  const w = await world()
  const a = await nlClinic(w.db)
  await optIn(w.db, a)
  const agency = followupClient(w.db, w.admin)
  assert.deepEqual((await agency.from('newsletter_subscribers').select('*').eq('organization_id', a.id)).data, [], 'a platform admin is not a member of every list')
  assert.deepEqual((await agency.from('newsletter_deliveries').select('*').eq('organization_id', a.id)).data, [])
  await scheduled(w, a, 3, { approve: false })
  assert.deepEqual((await agency.from('newsletter_issues').select('*').eq('organization_id', a.id)).data, [], 'nor of its issues')

  const summary = async (as: ReturnType<typeof followupClient>) => ((await as.rpc('newsletter_agency_summary', { p_from: at(-30), p_to: at(1) })).data ?? []) as { organization_id: string; subscribed: string | number }[]
  const mine = (await summary(agency)).find((r) => r.organization_id === a.id)
  assert.equal(Number(mine?.subscribed), 1, 'counts, without being assigned')
  assert.deepEqual(await summary(followupClient(w.db, a.owner)), [], 'a clinic gets nothing from the agency summary')

  await agency.from('newsletter_agency_assignments').insert({ organization_id: a.id, user_id: w.admin })
  assert.equal(((await agency.from('newsletter_subscribers').select('*').eq('organization_id', a.id)).data ?? []).length, 1)
  // A clinic cannot assign anyone, including itself to another clinic.
  const { error } = await followupClient(w.db, a.owner).from('newsletter_agency_assignments').insert({ organization_id: a.id, user_id: a.owner })
  assert.equal(error?.code, '42501')
})

test('an enquiry is not a subscription: imported leads wait for review, whatever their status or cookie consent', async () => {
  const w = await world()
  const c = await nlClinic(w.db)
  const quiz = await lead(w.db, c.id, { email: 'quiz.only@example.test', name: 'Иван Петров' })
  await w.db.query(`update public.leads set consent_marketing = true where id = $1`, [quiz])
  const lost = await lead(w.db, c.id, { email: 'lost.lead@example.test', name: 'Елена Тодорова' })
  await w.db.query(`update public.leads set status = 'lost' where id = $1`, [lost])
  await lead(w.db, c.id, { email: null })

  const reception = followupClient(w.db, c.reception)
  assert.equal(await importLeadsForReview(reception, c.id, staff(c)), 2)
  assert.equal(await importLeadsForReview(reception, c.id, staff(c)), 0, 'again: nobody is added twice')
  const list = await listSubscribers(reception, c.id)
  assert.deepEqual(list.map((s) => [s.status, s.first_name]).sort(), [['review_required', 'Елена'], ['review_required', 'Иван']])
  assert.ok(list.every((s) => !decide(s, issueAt, false).eligible))

  // The lost lead asks for the newsletter: eligible, and still lost in the pipeline.
  await optIn(w.db, c, 'lost.lead@example.test', { lead_id: lost })
  const after = await listSubscribers(reception, c.id)
  assert.deepEqual(after.map((s) => [s.email_normalized, s.status]).sort(), [['lost.lead@example.test', 'subscribed'], ['quiz.only@example.test', 'review_required']])
  assert.deepEqual(await rows(w.db, `select status from leads where id = $1`, [lost]), [{ status: 'lost' }])
  // Adding someone again without a permission does not take theirs away.
  await addSubscriber(reception, c.id, { email: 'lost.lead@example.test', permission: 'review_required', source: 'import' }, staff(c))
  assert.equal((await listSubscribers(reception, c.id)).find((s) => s.email_normalized === 'lost.lead@example.test')?.status, 'subscribed')
})

test('“subscribed” needs evidence, and the evidence cannot be edited afterwards', async () => {
  const w = await world()
  const c = await nlClinic(w.db)
  const reception = followupClient(w.db, c.reception)
  await assert.rejects(addSubscriber(reception, c.id, { email: 'no.evidence@example.test', permission: 'opt_in', evidence: 'да', source: 'staff' }, staff(c)), NewsletterError)
  await assert.rejects(addSubscriber(reception, c.id, { email: 'not an address', permission: 'review_required', source: 'staff' }, staff(c)), NewsletterError)
  await refused(addSubscriber(followupClient(w.db, c.viewer), c.id, { email: 'viewer@example.test', permission: 'opt_in', evidence: EVIDENCE, source: 'staff' }, { userId: c.viewer, source: 'staff' }))
  const { id } = await optIn(w.db, c)
  const events = await rows<{ id: string; evidence: string; consent_text_version: string }>(w.db, `select id, evidence, consent_text_version from newsletter_permission_events where subscriber_id = $1`, [id])
  assert.deepEqual(events.map((e) => [e.evidence, e.consent_text_version]), [[EVIDENCE, 'v1']])
  const { error } = await followupClient(w.db, c.owner).from('newsletter_permission_events').update({ evidence: 'нещо друго' }).eq('id', events[0].id)
  assert.equal(error?.code, '42501')
})

test('an article needs no reviewer: it can be ready, handed over, and its copy arrives scheduled and unchecked', async () => {
  const w = await world()
  const c = await nlClinic(w.db)
  const adminDb = followupClient(w.db, w.admin)
  const agencyActor: Actor = { userId: w.admin, source: 'agency' }
  const masters = await listMasters(adminDb)
  assert.equal(masters.length, 12)
  const master = masters[5]
  assert.equal(master.medical_review_status, 'not_reviewed')
  // "Ready" is an editorial decision. No name is recorded and none is asked for.
  await setMasterStatus(adminDb, master.id, 'ready', agencyActor)
  const ready = (await listMasters(adminDb)).find((m) => m.id === master.id)!
  assert.deepEqual([ready.editorial_status, ready.reviewed_by_name, ready.medical_review_status], ['ready', null, 'not_reviewed'])

  // Handed over by an agency user who is not assigned to the clinic.
  const id = await adoptMaster(adminDb, c.id, master.id, agencyActor)
  const owner = followupClient(w.db, c.owner)
  const issue = await getIssue(owner, c.id, id)
  assert.deepEqual([issue.status, checkState(issue), issue.approved_by, issue.approval_kind, issue.reviewed_by_name], ['scheduled', 'unchecked', null, null, null])
  assert.ok(issue.send_at && Date.parse(issue.send_at) > Date.now(), 'it is given a slot in the future')
  assert.equal(issue.timezone, 'Europe/Sofia')
  assert.match(issue.signoff, /clinic\.name/)
  // The slot is the clinic's own weekly time, and a second article gets the week after.
  const other = await getIssue(owner, c.id, await adoptMaster(adminDb, c.id, masters[6].id, agencyActor))
  assert.equal(Date.parse(other.send_at!) - Date.parse(issue.send_at!), 7 * 86_400_000)
  assert.equal(new Intl.DateTimeFormat('en-GB', { weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Sofia' }).format(new Date(issue.send_at!)), 'Tuesday 10:00')
  // Unassigned, the agency user still cannot read the clinic's issues.
  assert.deepEqual((await adminDb.from('newsletter_issues').select('*').eq('organization_id', c.id)).data, [])

  // Editing the library's text is a new version and stays ready: there is no review to lose.
  await saveMaster(adminDb, master.id, { title: master.title, subject: master.subject, preview: master.preview, body: `${master.body}\n\nДобавен абзац.`, disclaimer: master.disclaimer }, agencyActor)
  const edited = (await listMasters(adminDb)).find((m) => m.id === master.id)!
  assert.deepEqual([edited.editorial_status, edited.version], ['ready', master.version + 1])
  // The clinic's copy takes the new text only when handed over again - and is then a new, unchecked version on the same slot.
  await approveIssue(owner, c.id, id, issue.version, staff(c, 'owner'))
  await adoptMaster(adminDb, c.id, master.id, agencyActor)
  const refreshed = await getIssue(owner, c.id, id)
  assert.deepEqual([refreshed.version, checkState(refreshed), refreshed.status, refreshed.send_at, refreshed.master_version], [issue.version + 1, 'unchecked', 'scheduled', issue.send_at, master.version + 1])
})

test('the database’s slot and the application’s slot are the same instant, across daylight saving', async () => {
  const w = await world()
  const c = await nlClinic(w.db)
  for (const now of ['2026-11-23T10:00:00.000Z', '2026-11-24T08:00:00.000Z', '2027-03-24T12:00:00.000Z', '2027-10-27T12:00:00.000Z', '2027-03-30T06:59:00.000Z']) {
    const [{ slot }] = await rows<{ slot: Date }>(w.db, `select app.newsletter_next_free_slot($1, $2::timestamptz) as slot`, [c.id, now])
    assert.equal(new Date(slot).toISOString(), nextFreeSlot(now, 2, 600, 'Europe/Sofia', []), now)
  }
  // With the clinic's own day and time, and skipping a week another issue holds.
  await w.db.query(`update public.newsletter_settings set weekday = 4, send_minutes = 1050 where organization_id = $1`, [c.id])
  const issue = await scheduled(w, c, 0, { approve: false })
  await scheduleIssue(followupClient(w.db, c.owner), c.id, issue.id, '2026-11-26T17:30', staff(c, 'owner'), NOW)
  const [{ slot }] = await rows<{ slot: Date }>(w.db, `select app.newsletter_next_free_slot($1, $2::timestamptz) as slot`, [c.id, NOW])
  assert.equal(new Date(slot).toISOString(), nextFreeSlot(NOW, 4, 1050, 'Europe/Sofia', ['2026-11-26T15:30:00.000Z']))
  assert.equal(new Date(slot).toISOString(), '2026-12-03T15:30:00.000Z')
})

test('a person approves the exact version: the clinic, or its assigned Clear Advance manager - and it is recorded which', async () => {
  const w = await world()
  const c = await nlClinic(w.db)
  const adminDb = followupClient(w.db, w.admin)
  const agencyActor: Actor = { userId: w.admin, source: 'agency' }
  const owner = followupClient(w.db, c.owner)
  const first = await scheduled(w, c, 0, { approve: false })
  const second = await scheduled(w, c, 1, { approve: false }).catch(() => null)
  assert.equal(second, null, 'two issues cannot hold the same slot')
  const secondId = (await rows<{ id: string }>(w.db, `select id from newsletter_issues where organization_id = $1 and id <> $2`, [c.id, first.id]))[0].id

  // Not a receptionist, not a viewer, not an agency user who is not assigned, not another clinic's owner.
  const stranger = await nlClinic(w.db)
  await refused(approveIssue(followupClient(w.db, c.reception), c.id, first.id, first.version, staff(c)))
  await refused(approveIssue(followupClient(w.db, c.viewer), c.id, first.id, first.version, { userId: c.viewer, source: 'staff' }))
  await refused(approveIssue(adminDb, c.id, first.id, first.version, agencyActor))
  await refused(approveIssue(followupClient(w.db, stranger.owner), c.id, first.id, first.version, staff(stranger, 'owner')))
  // Not around the screen either: an approval cannot be written by hand, or for another version.
  for (const patch of [{ approved_version: first.version + 1 }, { approved_by: c.reception, approved_version: first.version }]) {
    const { data, error } = await followupClient(w.db, c.reception).from('newsletter_issues').update(patch).eq('id', first.id).select()
    assert.ok(error?.code === '42501' || (data ?? []).length === 0, JSON.stringify(patch))
  }
  assert.equal(checkState(await getIssue(owner, c.id, first.id)), 'unchecked')

  // The clinic's owner, of exactly the version on screen.
  await assert.rejects(approveIssue(owner, c.id, first.id, first.version - 1, staff(c, 'owner')), NewsletterError, 'a stale version is refused')
  await approveIssue(owner, c.id, first.id, first.version, staff(c, 'owner'))
  const byClinic = await getIssue(owner, c.id, first.id)
  assert.deepEqual([byClinic.status, byClinic.approved_by, byClinic.approval_kind, byClinic.approved_version, !!byClinic.approved_at], ['scheduled', c.owner, 'clinic', first.version, true])
  assert.equal(byClinic.send_at, first.send_at, 'approving does not move the time')

  // Martin: the platform admin assigned to the clinic.
  await adminDb.from('newsletter_agency_assignments').insert({ organization_id: c.id, user_id: w.admin })
  const other = await getIssue(adminDb, c.id, secondId)
  await approveIssue(adminDb, c.id, secondId, other.version, agencyActor)
  const byMartin = await getIssue(owner, c.id, secondId)
  assert.deepEqual([byMartin.approved_by, byMartin.approval_kind, byMartin.approved_version], [w.admin, 'martin', other.version])

  // An approved issue without a time is "approved", and still needs a time to go anywhere.
  await w.db.query(`update public.newsletter_issues set status = 'draft', send_at = null, approved_version = null where id = $1`, [secondId])
  await approveIssue(adminDb, c.id, secondId, other.version, agencyActor)
  assert.deepEqual([(await getIssue(owner, c.id, secondId)).status, (await getIssue(owner, c.id, secondId)).send_at], ['approved', null])
})

test('an edit after approval makes the issue unchecked again and keeps its slot; the article itself cannot be typed over', async () => {
  const w = await world()
  const c = await nlClinic(w.db)
  const issue = await scheduled(w, c, 1)
  const owner = followupClient(w.db, c.owner)
  assert.deepEqual([issue.status, checkState(issue), issue.send_at, issue.timezone], ['scheduled', 'approved', '2026-11-24T08:00:00.000Z', 'Europe/Sofia'], 'the clinic’s 10:00 is stored as the UTC instant it means')

  const { error } = await owner.from('newsletter_issues').update({ body: 'Гарантиран резултат за две седмици, без преглед.' }).eq('id', issue.id)
  assert.equal(error?.code, '42501')
  await assert.rejects(saveIssueText(owner, c.id, issue.id, { intro: 'Вижте <b>това</b>', signoff: issue.signoff }, staff(c, 'owner')), NewsletterError)

  await saveIssueText(followupClient(w.db, c.reception), c.id, issue.id, { intro: 'Здравейте, {{patient.first_name}}, ето темата за седмицата.', signoff: issue.signoff }, staff(c))
  const edited = await getIssue(owner, c.id, issue.id)
  assert.deepEqual([edited.version, edited.status, checkState(edited), edited.approved_by, edited.approval_kind, edited.send_at], [issue.version + 1, 'scheduled', 'unchecked', null, null, issue.send_at], 'the approval was of the old wording; the slot stays')
  // The old approval does not come back by naming the old version.
  await assert.rejects(approveIssue(owner, c.id, issue.id, issue.version, staff(c, 'owner')), NewsletterError)

  await assert.rejects(scheduleIssue(owner, c.id, issue.id, '2026-11-20T10:00', staff(c, 'owner'), NOW), NewsletterError, 'not in the past')
  // An unchecked issue can be given another time, and with none given it gets the clinic's next weekly slot.
  assert.equal(await scheduleIssue(owner, c.id, issue.id, '2026-12-01T10:00', staff(c, 'owner'), NOW), '2026-12-01T08:00:00.000Z')
  assert.equal(await scheduleIssue(owner, c.id, issue.id, null, staff(c, 'owner'), NOW), '2026-11-24T08:00:00.000Z')
  assert.equal(checkState(await getIssue(owner, c.id, issue.id)), 'unchecked')
})

test('unchecked at its send time: approved automatically, once, on the record - and then sent', async () => {
  const w = await world()
  const c = await nlClinic(w.db)
  await optIn(w.db, c, 'silent.one@example.test')
  await optIn(w.db, c, 'silent.two@example.test')
  const issue = await scheduled(w, c, 0, { approve: false })
  assert.deepEqual([issue.status, checkState(issue), issue.approved_at], ['scheduled', 'unchecked', null])

  // A minute early: nothing happens, and nothing is approved.
  assert.equal((await dispatchIssue(w.service, issue, w.ctx('2026-11-24T07:59:00.000Z'))).outcome, 'not_due')
  assert.equal(checkState(await getIssue(followupClient(w.db, c.owner), c.id, issue.id)), 'unchecked')

  // At its time, two workers at once.
  const [one, two] = await Promise.all([dispatchIssue(w.service, issue, w.ctx()), dispatchIssue(w.service, issue, w.ctx())])
  assert.deepEqual([one.outcome, two.outcome].sort(), ['not_due', 'sent'])
  assert.deepEqual([one.auto_approved, two.auto_approved].filter(Boolean), [true], 'exactly one of them approved it')
  assert.deepEqual(w.provider.to(), ['silent.one@example.test', 'silent.two@example.test'])

  const sent = await getIssue(followupClient(w.db, c.owner), c.id, issue.id)
  assert.deepEqual([sent.status, sent.approval_kind, sent.approved_by, sent.approved_version, sent.approved_at], ['sent', 'auto', null, issue.version, TUESDAY], 'approved at the send moment, by nobody')
  assert.equal(sent.sent_snapshot?.approval_kind, 'auto')
  const audit = await rows<{ action: string; actor_user_id: string | null; actor_source: string; detail: Record<string, unknown> }>(
    w.db, `select action, actor_user_id, actor_source, detail from newsletter_audit_events where object_id = $1 order by created_at`, [issue.id])
  assert.deepEqual(audit.map((a) => a.action), ['issue.adopted', 'issue.scheduled', 'issue.auto_approved', 'issue.sending', 'issue.sent'])
  const auto = audit.find((a) => a.action === 'issue.auto_approved')!
  assert.deepEqual([auto.actor_user_id, auto.actor_source, auto.detail.version], [null, 'system', issue.version])
  assert.doesNotMatch(JSON.stringify(audit), /@|silent/, 'codes and numbers only')

  // Run again, and again a day later: nobody is written to twice and it is not approved twice.
  assert.equal((await dispatchIssue(w.service, sent, w.ctx())).outcome, 'not_due')
  assert.equal((await dispatchIssue(w.service, issue, w.ctx(at(1, TUESDAY)))).outcome, 'not_due')
  assert.equal(w.provider.sent.size, 2)
  assert.deepEqual(await rows(w.db, `select count(*)::int as n from newsletter_audit_events where object_id = $1 and action = 'issue.auto_approved'`, [issue.id]), [{ n: 1 }])

  // The claim itself refuses a late automatic approval, whatever the caller says.
  const d = await nlClinic(w.db)
  await optIn(w.db, d)
  const late = await scheduled(w, d, 0, { approve: false })
  const { data } = await w.service.rpc('claim_newsletter_issue', { p_issue: late.id, p_now: at(0.05, TUESDAY) })
  assert.deepEqual(data, [], 'seventy-two minutes after its time nobody may approve it by silence')
  assert.equal(checkState(await getIssue(followupClient(w.db, d.owner), d.id, late.id)), 'unchecked')
  // A signed-in user cannot call the claim at all.
  assert.equal((await followupClient(w.db, d.owner).rpc('claim_newsletter_issue', { p_issue: late.id, p_now: TUESDAY })).error?.code, '42501')
  await cancelIssue(followupClient(w.db, d.owner), d.id, late.id, staff(d, 'owner'))
})

test('silence approves the scheduled moment only: an unchecked issue that cannot go at its time waits for a person', async () => {
  const w = await world()
  const gate = async (ctx: Partial<DispatchContext>, o: Parameters<typeof nlClinic>[1] = {}, prepare: (c: Clinic) => Promise<unknown> = async () => {}, now = TUESDAY) => {
    const c = await nlClinic(w.db, o)
    await optIn(w.db, c)
    const issue = await scheduled(w, c, 0, { approve: false })
    await prepare(c)
    const result = await dispatchIssue(w.service, await getIssue(followupClient(w.db, c.owner), c.id, issue.id), { ...w.ctx(now), ...ctx })
    const after = await getIssue(followupClient(w.db, c.owner), c.id, issue.id)
    assert.equal(w.provider.calls, 0, 'nothing was handed to the provider')
    assert.deepEqual([result.outcome, after.status, checkState(after), after.approval_kind, after.approved_at], ['missed', 'paused', 'unchecked', null, null], 'not sent, and not approved behind the gate')
    assert.deepEqual(await rows(w.db, `select count(*)::int as n from newsletter_audit_events where object_id = $1 and action = 'issue.auto_approved'`, [issue.id]), [{ n: 0 }])
    // The gate lifts a few minutes later. Nothing goes by itself.
    assert.equal((await dispatchIssue(w.service, after, w.ctx(at(0.004, now)))).outcome, 'not_due')
    assert.equal(w.provider.calls, 0)
    return { c, issue }
  }
  await gate({ envOn: false })
  await gate({ provider: null })
  await gate({ baseUrl: null })
  await gate({}, { sending: false })
  await gate({}, { verified: false })
  await gate({}, {}, (c) => saveClinicSettings(followupClient(w.db, c.owner), c.id, { paused: true }, staff(c, 'owner')))
  await w.db.query(`update public.newsletter_global set sending_paused = true`)
  await gate({})
  await w.db.query(`update public.newsletter_global set sending_paused = false`)
  // Every gate open, but the worker first saw it forty minutes late.
  const { c, issue } = await gate({}, {}, async () => {}, at(40 / 1440, TUESDAY))

  // A person takes it from there: resumed past its time, it has no time and is still unchecked.
  const owner = followupClient(w.db, c.owner)
  await resumeIssue(owner, c.id, issue.id, staff(c, 'owner'), at(1, TUESDAY))
  const resumed = await getIssue(owner, c.id, issue.id)
  assert.deepEqual([resumed.status, resumed.send_at, checkState(resumed)], ['draft', null, 'unchecked'])

  // A paused issue - someone's deliberate stop - is neither sent nor approved when its time passes.
  const p = await nlClinic(w.db)
  await optIn(w.db, p)
  const paused = await scheduled(w, p, 0, { approve: false })
  await pauseIssue(followupClient(w.db, p.owner), p.id, paused.id, staff(p, 'owner'))
  assert.equal((await dispatchIssue(w.service, await getIssue(followupClient(w.db, p.owner), p.id, paused.id), w.ctx())).outcome, 'not_due')
  const still = await getIssue(followupClient(w.db, p.owner), p.id, paused.id)
  assert.deepEqual([still.status, checkState(still)], ['paused', 'unchecked'])
  assert.equal(w.provider.calls, 0)
})

test('a disapproved issue is not sent and not approved later; the other clinic’s copy of the same article goes as planned', async () => {
  const w = await world()
  const a = await nlClinic(w.db)
  const b = await nlClinic(w.db)
  await optIn(w.db, a, 'reader.a@example.test')
  await optIn(w.db, b, 'reader.b@example.test')
  const issueA = await scheduled(w, a, 0, { approve: false })
  const issueB = await scheduled(w, b, 0, { approve: false })
  const ownerA = followupClient(w.db, a.owner)
  const adminDb = followupClient(w.db, w.admin)

  // Who may say no: the same people who may say yes.
  await refused(disapproveIssue(followupClient(w.db, a.reception), a.id, issueA.id, 'не ми харесва', staff(a)))
  await refused(disapproveIssue(adminDb, a.id, issueA.id, null, { userId: w.admin, source: 'agency' }))
  await refused(disapproveIssue(followupClient(w.db, b.owner), a.id, issueA.id, null, staff(b, 'owner')))

  await disapproveIssue(ownerA, a.id, issueA.id, 'Темата не е подходяща за нашите пациенти', staff(a, 'owner'))
  const no = await getIssue(ownerA, a.id, issueA.id)
  assert.deepEqual([no.status, checkState(no), no.send_at, no.disapproved_by, no.disapproval_kind, no.disapproval_reason, !!no.disapproved_at], ['disapproved', 'disapproved', null, a.owner, 'clinic', 'Темата не е подходяща за нашите пациенти', true])
  assert.deepEqual([no.approved_version, no.approval_kind], [null, null])
  // The reason is the clinic's text: the audit trail says only that one was given.
  const trail = await rows<{ detail: Record<string, unknown> }>(w.db, `select detail from newsletter_audit_events where object_id = $1 and action = 'issue.disapproved'`, [issueA.id])
  assert.deepEqual([trail.length, trail[0].detail.reason_given], [1, true])
  assert.doesNotMatch(JSON.stringify(trail), /подходяща/)

  // Its time comes and goes, for both clinics.
  assert.equal((await dispatchIssue(w.service, no, w.ctx())).outcome, 'not_due')
  const resultB = await dispatchIssue(w.service, issueB, w.ctx())
  assert.deepEqual([resultB.outcome, resultB.auto_approved, resultB.accepted], ['sent', true, 1])
  assert.deepEqual(w.provider.to(), ['reader.b@example.test'])
  assert.equal((await dispatchIssue(w.service, no, w.ctx(at(3, TUESDAY)))).outcome, 'not_due')
  const after = await getIssue(ownerA, a.id, issueA.id)
  assert.deepEqual([after.status, after.approval_kind, after.sent_at], ['disapproved', null, null])
  assert.deepEqual(w.provider.to(), ['reader.b@example.test'])
  // The claim refuses it directly, too.
  assert.deepEqual((await w.service.rpc('claim_newsletter_issue', { p_issue: issueA.id, p_now: TUESDAY })).data, [])

  // Clear Advance sees the disapproval across clinics, without being assigned; a clinic sees nothing there.
  const seen = ((await adminDb.rpc('newsletter_agency_disapprovals')).data ?? []) as { organization_id: string; issue_number: number; disapproval_kind: string; disapproval_reason: string }[]
  assert.deepEqual(seen.filter((d) => d.organization_id === a.id).map((d) => [d.issue_number, d.disapproval_kind, d.disapproval_reason]), [[issueA.number, 'clinic', 'Темата не е подходяща за нашите пациенти']])
  assert.ok(!seen.some((d) => d.organization_id === b.id))
  assert.deepEqual((await ownerA.rpc('newsletter_agency_disapprovals')).data, [])
  const counts = ((await adminDb.rpc('newsletter_agency_checks')).data ?? []) as { organization_id: string; disapproved: string | number; unchecked_scheduled: string | number }[]
  assert.equal(Number(counts.find((r) => r.organization_id === a.id)?.disapproved), 1)
  assert.deepEqual((await ownerA.rpc('newsletter_agency_checks')).data, [])
  // And still cannot open the issue itself.
  assert.deepEqual((await adminDb.from('newsletter_issues').select('*').eq('organization_id', a.id)).data, [])

  // An edit does not undo a disapproval, and neither does trying to approve or schedule it.
  await saveIssueText(ownerA, a.id, issueA.id, { intro: 'Здравейте, {{patient.first_name}}, променихме въведението.', signoff: no.signoff }, staff(a, 'owner'))
  const editedNo = await getIssue(ownerA, a.id, issueA.id)
  assert.deepEqual([editedNo.status, editedNo.version, editedNo.send_at], ['disapproved', no.version + 1, null])
  await assert.rejects(approveIssue(ownerA, a.id, issueA.id, editedNo.version, staff(a, 'owner')), NewsletterError)
  await assert.rejects(scheduleIssue(ownerA, a.id, issueA.id, '2026-12-01T10:00', staff(a, 'owner'), NOW), NewsletterError)
  const direct = await ownerA.from('newsletter_issues').update({ approved_version: editedNo.version }).eq('id', issueA.id)
  assert.equal(direct.error?.code, '42501')

  // A person takes it up again: unchecked, on a new future slot. Not a receptionist.
  await refused(takeUpIssue(followupClient(w.db, a.reception), a.id, issueA.id, staff(a), at(3, TUESDAY)))
  const slot = await takeUpIssue(ownerA, a.id, issueA.id, staff(a, 'owner'), at(3, TUESDAY))
  const back = await getIssue(ownerA, a.id, issueA.id)
  assert.deepEqual([back.status, checkState(back), back.send_at, back.disapproved_at, back.disapproval_reason], ['scheduled', 'unchecked', slot, null, null])
  assert.equal(slot, '2026-12-01T08:00:00.000Z')
  assert.deepEqual(((await adminDb.rpc('newsletter_agency_disapprovals')).data as { organization_id: string }[]).filter((d) => d.organization_id === a.id), [])

  // Clear Advance, once assigned, may disapprove as well - and it is recorded as Clear Advance's.
  await adminDb.from('newsletter_agency_assignments').insert({ organization_id: a.id, user_id: w.admin })
  await disapproveIssue(adminDb, a.id, issueA.id, null, { userId: w.admin, source: 'agency' })
  const byMartin = await getIssue(ownerA, a.id, issueA.id)
  assert.deepEqual([byMartin.status, byMartin.disapproval_kind, byMartin.disapproved_by, byMartin.disapproval_reason], ['disapproved', 'martin', w.admin, null])
  // A sent issue cannot be disapproved after the fact.
  await assert.rejects(disapproveIssue(followupClient(w.db, b.owner), b.id, issueB.id, null, staff(b, 'owner')), NewsletterError)
})

test('at send time everyone is decided on again, the answer is written down, and only the eligible are written to', async () => {
  const w = await world()
  const c = await nlClinic(w.db)
  const reception = followupClient(w.db, c.reception)
  await optIn(w.db, c, 'maria@example.test')
  await optIn(w.db, c, 'petar@example.test', { first_name: 'Петър' })
  const { id: leaving } = await optIn(w.db, c, 'elena@example.test')
  await addSubscriber(reception, c.id, { email: 'ivan@example.test', permission: 'review_required', source: 'import' }, staff(c))
  const issue = await scheduled(w, c)

  const estimate = tally(await project(reception, c.id, issue, issue.send_at!))
  assert.deepEqual([estimate.eligible, estimate.excluded], [3, 1])
  // Between the estimate and the send, one person leaves. The send-time check is what counts.
  await stopSubscriber(reception, c.id, leaving, 'unsubscribed', staff(c))

  assert.deepEqual((await dispatchIssue(w.service, issue, w.ctx('2026-11-24T07:59:00.000Z'))).outcome, 'not_due')
  const result = await dispatchIssue(w.service, issue, w.ctx())
  assert.deepEqual([result.outcome, result.accepted, result.excluded], ['sent', 2, 2])
  assert.deepEqual(w.provider.to(), ['maria@example.test', 'petar@example.test'])

  const decisions = await rows<{ eligible: boolean; reason: string }>(w.db, `select eligible, reason from newsletter_recipient_decisions where issue_id = $1 order by reason`, [issue.id])
  assert.deepEqual(decisions.map((d) => d.reason), ['eligible', 'eligible', 'no_permission', 'unsubscribed'])
  const sent = await getIssue(reception, c.id, issue.id)
  assert.equal(sent.status, 'sent')
  assert.deepEqual([sent.sent_snapshot?.version, sent.sent_snapshot?.intended, sent.sent_snapshot?.accepted, sent.sent_snapshot?.excluded], [issue.version, 2, 2, 2])
  assert.equal(sent.sent_snapshot?.from, `Клиника <news@${c.slug}.example.test>`)

  // The exact message each person was sent is on file, with their own way out and nobody else's.
  const mail = [...w.provider.sent.values()].find((s) => s.message.to === 'petar@example.test')!.message
  assert.match(mail.one_click_url, /^https:\/\/app\.example\.test\/api\/v1\/newsletter\/unsubscribe\/[0-9a-f-]{36}$/)
  assert.match(mail.text, /^Здравейте, Петър,/)
  const [{ unsubscribe_token }] = await rows<{ unsubscribe_token: string }>(w.db, `select unsubscribe_token from newsletter_subscribers where organization_id = $1 and email_normalized = 'petar@example.test'`, [c.id])
  assert.equal(mail.unsubscribe_url, `https://app.example.test/n/${unsubscribe_token}`)
  const kept = await rows<{ body_text: string; status: string; delivered_at: string | null; issue_version: number }>(w.db, `select body_text, status, delivered_at, issue_version from newsletter_deliveries where issue_id = $1 and to_address = 'petar@example.test'`, [issue.id])
  assert.deepEqual([kept[0].body_text, kept[0].status, kept[0].delivered_at, kept[0].issue_version], [mail.text, 'accepted', null, issue.version], 'accepted by the provider is not delivered')
  // A sent issue is history.
  await refused(saveIssueText(followupClient(w.db, c.owner), c.id, issue.id, { intro: 'Ново начало', signoff: '' }, staff(c, 'owner')))
})

test('run twice, run at once, or retried after a failure: one message per person', async () => {
  const w = await world()
  const c = await nlClinic(w.db)
  for (let i = 0; i < 5; i++) await optIn(w.db, c)
  const issue = await scheduled(w, c)

  const [first, second] = await Promise.all([dispatchIssue(w.service, issue, w.ctx()), dispatchIssue(w.service, issue, w.ctx())])
  assert.deepEqual([first.outcome, second.outcome].sort(), ['not_due', 'sent'], 'one of two workers claims the issue')
  assert.equal(w.provider.sent.size, 5)
  await dispatchDue(w.service, w.ctx(at(1, TUESDAY)))
  assert.equal(w.provider.sent.size, 5)
  assert.deepEqual(await rows(w.db, `select count(*)::int as n from newsletter_deliveries where issue_id = $1`, [issue.id]), [{ n: 5 }])
  // The database itself refuses a second row for the same person and issue.
  await assert.rejects(w.db.query(`insert into newsletter_deliveries (organization_id, issue_id, email_hash, issue_version, from_address, subject, body_html, body_text, idem_key) select organization_id, issue_id, email_hash, 1, 'x', 'x', 'x', 'x', 'other' from newsletter_deliveries where issue_id = $1 limit 1`, [issue.id]))

  // A provider that fails twice: the issue stays "sending", and the retry sends once.
  const d = await nlClinic(w.db)
  await optIn(w.db, d, 'retry@example.test')
  const again = await scheduled(w, d, 2)
  w.provider.failNext = 1
  assert.equal((await dispatchIssue(w.service, again, w.ctx())).outcome, 'retrying')
  assert.equal((await getIssue(followupClient(w.db, d.owner), d.id, again.id)).status, 'sending')
  const retried = (await dispatchDue(w.service, w.ctx(at(0.01, TUESDAY)))).find((r) => r.issue_id === again.id)
  assert.deepEqual([retried?.outcome, retried?.accepted], ['sent', 1])
  assert.deepEqual(await rows(w.db, `select attempts, status from newsletter_deliveries where issue_id = $1`, [again.id]), [{ attempts: 2, status: 'accepted' }])
  assert.equal(w.provider.to().filter((to) => to === 'retry@example.test').length, 1)
})

test('with any one switch off nothing is sent; a paused or cancelled issue sends nothing; a missed one is not sent late', async () => {
  const w = await world()
  const held = async (prepare: (c: Clinic, issue: IssueRow) => Promise<unknown>, ctx: Partial<DispatchContext> = {}, o: Parameters<typeof nlClinic>[1] = {}) => {
    const c = await nlClinic(w.db, o)
    await optIn(w.db, c)
    const issue = await scheduled(w, c)
    await prepare(c, issue)
    const result = await dispatchIssue(w.service, await getIssue(followupClient(w.db, c.owner), c.id, issue.id), { ...w.ctx(), ...ctx })
    assert.equal(w.provider.calls, 0)
    return { c, issue, result }
  }
  assert.deepEqual((await held(async () => {}, { envOn: false })).result.blockers, ['env_off'])
  assert.deepEqual((await held(async () => {}, { provider: null })).result.blockers, ['no_provider'])
  assert.equal((await held(async () => {}, { baseUrl: null })).result.outcome, 'held')
  assert.deepEqual((await held(async () => {}, {}, { sending: false })).result.blockers, ['sending_off'])
  assert.deepEqual((await held(async () => {}, {}, { verified: false })).result.blockers, ['sender_unverified'])
  assert.deepEqual((await held((c) => saveClinicSettings(followupClient(w.db, c.owner), c.id, { paused: true }, staff(c, 'owner')))).result.blockers, ['clinic_paused'])
  await w.db.query(`update public.newsletter_global set sending_paused = true`)
  assert.deepEqual((await held(async () => {})).result.blockers, ['global_paused'])
  await w.db.query(`update public.newsletter_global set sending_paused = false`)

  const paused = await held((c, issue) => pauseIssue(followupClient(w.db, c.owner), c.id, issue.id, staff(c, 'owner')))
  assert.equal(paused.result.outcome, 'not_due')
  await dispatchDue(w.service, w.ctx(at(0.02, TUESDAY)))
  const cancelled = await nlClinic(w.db)
  await optIn(w.db, cancelled)
  const gone = await scheduled(w, cancelled)
  await cancelIssue(followupClient(w.db, cancelled.owner), cancelled.id, gone.id, staff(cancelled, 'owner'))
  const before = w.provider.sent.size
  await dispatchDue(w.service, w.ctx(at(0.03, TUESDAY)))
  assert.ok(![...w.provider.sent.values()].some((s) => s.message.from.includes(paused.c.slug) || s.message.from.includes(cancelled.slug)))
  assert.equal((await getIssue(followupClient(w.db, cancelled.owner), cancelled.id, gone.id)).status, 'cancelled')
  void before

  // Resumed after its time has passed: approved again, waiting for a new time - not sent at once.
  await resumeIssue(followupClient(w.db, paused.c.owner), paused.c.id, paused.issue.id, staff(paused.c, 'owner'), at(1, TUESDAY))
  assert.deepEqual([(await getIssue(followupClient(w.db, paused.c.owner), paused.c.id, paused.issue.id)).status], ['approved'])

  // Held for seven hours with sending off: it stops waiting and asks for a person.
  const late = await nlClinic(w.db, { sending: false })
  await optIn(w.db, late)
  const missed = await scheduled(w, late)
  assert.equal((await dispatchIssue(w.service, missed, w.ctx(at(7 / 24, TUESDAY)))).outcome, 'missed')
  assert.equal((await getIssue(followupClient(w.db, late.owner), late.id, missed.id)).status, 'paused')
  assert.deepEqual(await rows(w.db, `select count(*)::int as n from newsletter_deliveries where issue_id = $1`, [missed.id]), [{ n: 0 }])
})

test('the same address on two clinics’ lists: leaving one leaves the other exactly as it was', async () => {
  const w = await world()
  const a = await nlClinic(w.db)
  const b = await nlClinic(w.db)
  const shared = 'two.clinics@example.test'
  await optIn(w.db, a, shared)
  await optIn(w.db, b, shared)
  const tokens = await rows<{ organization_id: string; unsubscribe_token: string }>(w.db, `select organization_id, unsubscribe_token from newsletter_subscribers where email_normalized = $1 and organization_id in ($2, $3)`, [shared, a.id, b.id])
  const tokenA = tokens.find((t) => t.organization_id === a.id)!.unsubscribe_token
  assert.notEqual(tokenA, tokens.find((t) => t.organization_id === b.id)!.unsubscribe_token)

  assert.equal(await unsubscribeByToken(w.service, 'not-a-token', NOW), false)
  assert.equal(await unsubscribeByToken(w.service, crypto.randomUUID(), NOW), false)
  assert.equal(await unsubscribeByToken(w.service, tokenA, NOW), true)
  assert.equal(await unsubscribeByToken(w.service, tokenA, NOW), true, 'pressing it twice is not an error')

  const state = async (c: Clinic) => (await listSubscribers(followupClient(w.db, c.owner), c.id)).find((s) => s.email_normalized === shared)!
  assert.deepEqual([(await state(a)).status, (await state(a)).suppression], ['unsubscribed', 'unsubscribed'])
  assert.deepEqual([(await state(b)).status, (await state(b)).suppression], ['subscribed', null])
  assert.deepEqual(await rows(w.db, `select count(*)::int as n from newsletter_suppressions where organization_id = $1`, [b.id]), [{ n: 0 }])

  const issueA = await scheduled(w, a)
  const issueB = await scheduled(w, b)
  assert.equal((await dispatchIssue(w.service, issueA, w.ctx())).accepted, 0)
  assert.equal((await dispatchIssue(w.service, issueB, w.ctx())).accepted, 1)
  assert.deepEqual([...w.provider.sent.values()].map((s) => s.message.from), [`Клиника <news@${b.slug}.example.test>`], 'and the two clinics’ senders are never mixed')

  // The person changes their mind: an owner lifts it, with evidence. A complaint could not be lifted this way.
  const owner = followupClient(w.db, a.owner)
  await assert.rejects(resubscribe(owner, a.id, (await state(a)).id, 'да', staff(a, 'owner'), NOW), NewsletterError)
  await resubscribe(owner, a.id, (await state(a)).id, 'Обади се на 23.11.2026 и поиска отново да получава бюлетина', staff(a, 'owner'), NOW)
  assert.equal((await state(a)).status, 'subscribed')
  // A subscriber's own choice of rhythm, from their page.
  assert.equal(await setFrequencyByToken(w.service, tokenA, 'fortnightly'), true)
  assert.equal((await state(a)).frequency, 'fortnightly')
})

test('what the provider reports: delivered is its own fact, a callback counts once, a bounce stops that clinic only', async () => {
  const w = await world()
  const a = await nlClinic(w.db)
  const b = await nlClinic(w.db)
  await optIn(w.db, a, 'ok@example.test')
  await optIn(w.db, a, 'gone@example.test')
  await optIn(w.db, a, 'angry@example.test')
  await optIn(w.db, b, 'gone@example.test')
  const issue = await scheduled(w, a)
  await dispatchIssue(w.service, issue, w.ctx())
  const idOf = (to: string) => [...w.provider.sent.values()].find((s) => s.message.to === to)!.provider_id
  const event = (to: string, type: Parameters<typeof recordProviderEvent>[1]['type'], n = 1) => recordProviderEvent(w.service, { event_id: `evt_${to}_${type}_${n}`, provider_id: idOf(to), type, occurred_at: at(0.001 * n, TUESDAY) })

  assert.equal(await recordProviderEvent(w.service, { event_id: 'evt_x', provider_id: 'nobody', type: 'delivered', occurred_at: TUESDAY }), 'unknown')
  assert.equal(await event('ok@example.test', 'delivered'), 'recorded')
  assert.equal(await event('ok@example.test', 'delivered'), 'duplicate')
  assert.equal(await event('ok@example.test', 'clicked'), 'recorded')
  assert.equal(await event('ok@example.test', 'clicked', 2), 'recorded', 'a second click is recorded as an event')
  assert.equal(await event('gone@example.test', 'soft_bounced'), 'recorded')
  assert.equal((await listSubscribers(followupClient(w.db, a.owner), a.id)).find((s) => s.email_normalized === 'gone@example.test')?.status, 'subscribed', 'a temporary failure says nothing about the address')
  assert.equal(await event('gone@example.test', 'bounced'), 'recorded')
  assert.equal(await event('angry@example.test', 'delivered'), 'recorded')
  assert.equal(await event('angry@example.test', 'complained'), 'recorded')
  // A "delivered" arriving late does not undo a bounce.
  assert.equal(await event('gone@example.test', 'delivered', 9), 'recorded')

  const reader = followupClient(w.db, a.owner)
  const deliveries = ((await reader.from('newsletter_deliveries').select('*').eq('organization_id', a.id).eq('issue_id', issue.id)).data ?? []) as DeliveryRow[]
  assert.deepEqual(deliveries.map((d) => [d.to_address, d.status]).sort(), [['angry@example.test', 'complained'], ['gone@example.test', 'bounced'], ['ok@example.test', 'delivered']])
  const t = totals(deliveries, { clickTracking: true })
  assert.deepEqual([t.intended, t.accepted, t.delivered, t.bounced, t.complained, t.clickers], [3, 3, 3, 1, 1, 1], 'one person who clicked twice is one clicker')
  const states = await listSubscribers(reader, a.id)
  assert.deepEqual(states.map((s) => [s.email_normalized, s.status]).sort(), [['angry@example.test', 'complained'], ['gone@example.test', 'bounced'], ['ok@example.test', 'subscribed']])
  assert.equal((await listSubscribers(followupClient(w.db, b.owner), b.id))[0].status, 'subscribed', 'the other clinic’s row for the same address is untouched')

  // A bounce is not lifted from the application, and it outlives an erased subscriber.
  const bounced = states.find((s) => s.status === 'bounced')!
  await assert.rejects(resubscribe(reader, a.id, bounced.id, 'Пациентът каза, че адресът работи отново', staff(a, 'owner'), NOW), NewsletterError)
  const [{ id: suppression }] = await rows<{ id: string }>(w.db, `select id from newsletter_suppressions where organization_id = $1 and reason = 'hard_bounce'`, [a.id])
  assert.equal((await reader.from('newsletter_suppressions').update({ lifted_at: NOW }).eq('id', suppression)).error?.code, '42501')
  await refused(eraseSubscriber(followupClient(w.db, a.reception), a.id, bounced.id, staff(a)))
  await eraseSubscriber(reader, a.id, bounced.id, staff(a, 'owner'))
  await optIn(w.db, a, 'gone@example.test')
  assert.equal((await listSubscribers(reader, a.id)).find((s) => s.email_normalized === 'gone@example.test')?.status, 'bounced')
  // The record of who was decided in or out still reads after the erasure.
  assert.deepEqual(await rows(w.db, `select count(*)::int as n from newsletter_recipient_decisions where issue_id = $1`, [issue.id]), [{ n: 3 }])
})

test('a stop pressed while an issue is going out takes effect within the run', async () => {
  const w = await world()
  const c = await nlClinic(w.db)
  for (let i = 0; i < 45; i++) await optIn(w.db, c)
  const issue = await scheduled(w, c)
  // The clinic pauses after the twentieth message has been handed over.
  const provider = w.provider
  const send = provider.send.bind(provider)
  provider.send = async (message, key) => {
    const out = await send(message, key)
    if (provider.sent.size === 20) await w.db.query(`update public.newsletter_settings set paused = true where organization_id = $1`, [c.id])
    return out
  }
  const result = await dispatchIssue(w.service, issue, w.ctx())
  assert.equal(result.outcome, 'stopped')
  assert.equal(provider.sent.size, 20)
  assert.equal((await getIssue(followupClient(w.db, c.owner), c.id, issue.id)).status, 'paused')
  const audit = await rows<{ action: string }>(w.db, `select action from newsletter_audit_events where organization_id = $1 and object_id = $2 order by created_at`, [c.id, issue.id])
  assert.deepEqual(audit.map((a) => a.action), ['issue.adopted', 'issue.approved', 'issue.scheduled', 'issue.sending', 'issue.stopped'])
  // Nothing in the audit trail names a person or carries message text.
  const details = await rows<{ detail: unknown }>(w.db, `select detail from newsletter_audit_events where organization_id = $1`, [c.id])
  assert.doesNotMatch(JSON.stringify(details), /@|Мария|Здравейте/)
})

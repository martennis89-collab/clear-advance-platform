import assert from 'node:assert/strict'
import test from 'node:test'
import {
  alertClinicIfReady,
  buildBookingAlert,
  sendBookingAlert,
  type AlertStore,
  type LeadForAlert,
  type OrgForAlert,
} from '../lib/booking-alert.ts'
import { organizationSettings } from '../lib/organization-settings.ts'

const org: OrgForAlert = {
  id: 'org-1',
  slug: 'anton-petev',
  name: 'Anton Petev Dental Centre',
  locale: 'bg',
  booking_alert_email: 'clinic@example.bg',
}

const lead: LeadForAlert = {
  id: 'lead-1',
  name: 'Мария Иванова',
  phone_e164: '+359888123456',
  email: 'maria@example.bg',
  qualification: { funnel: 'Тест (въпросник)', city: 'Хасково', quiz_score: '12', question_1: 'Кървят ли венците? → Понякога' },
}

function memoryStore(alreadyAlerted = false) {
  const calls = { claim: 0, release: 0 }
  let alerted = alreadyAlerted
  const store: AlertStore = {
    async claim() {
      calls.claim++
      if (alerted) return null
      alerted = true
      return lead
    },
    async release() {
      calls.release++
      alerted = false
    },
  }
  return { store, calls, isAlerted: () => alerted }
}

function withEnv(env: Record<string, string>, fn: () => Promise<void>) {
  const keys = ['RESEND_API_KEY', 'NOTIFICATION_FROM_EMAIL', 'APP_BASE_URL']
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  keys.forEach((k) => delete process.env[k])
  Object.assign(process.env, env)
  const realFetch = globalThis.fetch
  return fn().finally(() => {
    globalThis.fetch = realFetch
    keys.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])))
  })
}

const ENV = { RESEND_API_KEY: 're_test', NOTIFICATION_FROM_EMAIL: 'Clear Advance <alerts@clearadvance.eu>', APP_BASE_URL: 'https://app.clearadvance.eu/' }

test('the email tells the clinic to call, with the patient, the note, the answers and a link', () => {
  const mail = buildBookingAlert({ organization: org, lead, note: 'Предпочита следобед', baseUrl: 'https://app.clearadvance.eu/' })
  assert.match(mail.subject, /^Потвърден лийд — обадете се за час: Мария Иванова$/)
  assert.ok(mail.html.includes('+359888123456'))
  assert.ok(mail.html.includes('Предпочита следобед'))
  assert.ok(mail.html.includes('Хасково'))
  assert.ok(mail.html.includes('https://app.clearadvance.eu/o/anton-petev/leads/lead-1'))
  assert.ok(mail.text.includes('Телефон: +359888123456'))
  assert.ok(mail.text.includes('Бележка от обаждането'))
  assert.ok(mail.text.includes('„Записан час“'))
})

test('quiz_score is never put in front of the clinic', () => {
  const mail = buildBookingAlert({ organization: org, lead, note: null, baseUrl: 'https://x.test' })
  assert.ok(!/quiz.score/i.test(mail.html) && !/quiz.score/i.test(mail.text))
  // The other answers do appear, so this proves the filter and not an empty list.
  assert.ok(mail.text.includes('Хасково'))
})

test('no note means no empty note section', () => {
  const mail = buildBookingAlert({ organization: org, lead, note: null, baseUrl: 'https://x.test' })
  assert.ok(!mail.html.includes('Бележка от обаждането'))
  assert.ok(!mail.text.includes('Бележка от обаждането'))
})

test('an English clinic gets an English email', () => {
  const mail = buildBookingAlert({ organization: { ...org, locale: 'en' }, lead, note: null, baseUrl: 'https://x.test' })
  assert.match(mail.subject, /^Confirmed lead — call to book:/)
  assert.ok(mail.text.includes('Booked'))
})

test('patient-typed text cannot inject markup or extra headers', () => {
  const evil: LeadForAlert = { ...lead, name: 'Ана<script>alert(1)</script>\nBcc: x@evil.test' }
  const mail = buildBookingAlert({ organization: org, lead: evil, note: '<img src=x onerror=1>', baseUrl: 'https://x.test' })
  assert.ok(!mail.html.includes('<script>') && !mail.html.includes('<img'))
  assert.ok(!/[\r\n]/.test(mail.subject))
})

test('sends to the clinic address through Resend', () =>
  withEnv(ENV, async () => {
    let call: { url: string; body: Record<string, unknown> } | undefined
    globalThis.fetch = (async (url: string, init: { body: string }) => {
      call = { url, body: JSON.parse(init.body) }
      return { ok: true, status: 200 }
    }) as unknown as typeof fetch
    const result = await sendBookingAlert({ organization: org, lead, note: null })
    // a send now also says which message it was and where it went (tests/alert-delivery.test.mts)
    assert.equal(typeof result === 'string' ? result : result.result, 'sent')
    assert.equal(call?.url, 'https://api.resend.com/emails')
    assert.deepEqual(call?.body.to, ['clinic@example.bg'])
    assert.equal(call?.body.from, 'Clear Advance <alerts@clearadvance.eu>')
  }))

test('unconfigured sending is skipped, not an error', () =>
  withEnv({}, async () => {
    globalThis.fetch = (async () => {
      throw new Error('must not be called')
    }) as unknown as typeof fetch
    assert.equal(await sendBookingAlert({ organization: org, lead, note: null }), 'skipped')
  }))

test('a provider error is reported as failed', () =>
  withEnv(ENV, async () => {
    globalThis.fetch = (async () => ({ ok: false, status: 500 })) as unknown as typeof fetch
    assert.equal(await sendBookingAlert({ organization: org, lead, note: null }), 'failed')
  }))

test('no clinic address: nothing is claimed, so a later address still alerts', async () => {
  const { store, calls } = memoryStore()
  const result = await alertClinicIfReady({ store, organization: { ...org, booking_alert_email: null }, leadId: 'lead-1', note: null })
  assert.equal(result, 'no_recipient')
  assert.equal(calls.claim, 0)
})

test('the first qualification sends exactly one alert', async () => {
  const { store, calls } = memoryStore()
  let sent = 0
  const send = async () => (sent++, 'sent' as const)
  assert.equal(await alertClinicIfReady({ store, organization: org, leadId: 'lead-1', note: null, send }), 'sent')
  assert.equal(await alertClinicIfReady({ store, organization: org, leadId: 'lead-1', note: null, send }), 'already_alerted')
  assert.equal(sent, 1)
  assert.equal(calls.release, 0)
})

test('a lead that was already alerted is never alerted again', async () => {
  const { store } = memoryStore(true)
  let sent = 0
  const result = await alertClinicIfReady({ store, organization: org, leadId: 'lead-1', note: null, send: async () => (sent++, 'sent') })
  assert.equal(result, 'already_alerted')
  assert.equal(sent, 0)
})

test('a failed send hands the claim back so saving the stage again retries', async () => {
  const { store, calls, isAlerted } = memoryStore()
  const failing = await alertClinicIfReady({ store, organization: org, leadId: 'lead-1', note: null, send: async () => 'failed' })
  assert.equal(failing, 'failed')
  assert.equal(calls.release, 1)
  assert.equal(isAlerted(), false)

  const retry = await alertClinicIfReady({ store, organization: org, leadId: 'lead-1', note: null, send: async () => 'sent' })
  assert.equal(retry, 'sent')
  assert.equal(isAlerted(), true)
})

function settingsForm(extra: Record<string, string> = {}) {
  const form = new FormData()
  const fields = {
    client_type: 'lead_generation',
    industry: 'dental',
    locale: 'bg',
    default_phone_country: 'BG',
    currency: 'EUR',
    timezone: 'Europe/Sofia',
    ...extra,
  }
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  return form
}

test('the ready-to-book address is optional and must be a plain address', () => {
  assert.equal(organizationSettings(settingsForm()).booking_alert_email, null)
  assert.equal(organizationSettings(settingsForm({ booking_alert_email: ' clinic@example.bg ' })).booking_alert_email, 'clinic@example.bg')
  assert.throws(() => organizationSettings(settingsForm({ booking_alert_email: 'not-an-address' })))
  assert.throws(() => organizationSettings(settingsForm({ booking_alert_email: 'Name <a@b.bg>' })))
})

test('fields are plain "Label: value" lines, not a table that can lose its spacing', () => {
  const mail = buildBookingAlert({ organization: org, lead, note: null, baseUrl: 'https://x.test' })
  assert.ok(!mail.html.includes('<table'))
  // A literal colon and space sit between every label and its value.
  assert.match(mail.html, /Телефон:<\/span> <strong>\+359888123456<\/strong>/)
  assert.match(mail.html, /Име:<\/span> <strong>Мария Иванова<\/strong>/)
  assert.ok(mail.html.includes('<br>'))
})

test('a Bulgarian clinic sees Bulgarian labels for the form answers', () => {
  const mail = buildBookingAlert({
    organization: org,
    lead: { ...lead, qualification: { city: 'Хасково', audience: 'За себе си', form_page: 'quiz.antonpetev.com/', funnel: 'Тест (въпросник)', quiz_result: 'B — среден риск', question_2: 'Кървят ли венците? → Понякога' } },
    note: null,
    baseUrl: 'https://x.test',
  })
  for (const label of ['Град:', 'За кого:', 'Страница на формата:', 'Откъде идва запитването:', 'Резултат от теста:', 'Въпрос 2:']) {
    assert.ok(mail.text.includes(label), label)
  }
  assert.ok(!/City|Funnel|Audience/.test(mail.text))
})

test('an unknown answer key still gets a readable label', () => {
  const mail = buildBookingAlert({ organization: org, lead: { ...lead, qualification: { preferred_time: 'Следобед' } }, note: null, baseUrl: 'https://x.test' })
  assert.ok(mail.text.includes('Preferred time: Следобед'))
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { sendLeadConfirmation } from '../lib/patient-email.ts'
import { organizationSettings } from '../lib/organization-settings.ts'

const ORG = {
  slug: 'kamborlieva',
  name: 'Diamond Clinic',
  locale: 'bg' as const,
  patient_email_from: 'Diamond Clinic <hello@send.diamondclinic.bg>',
  patient_email_reply_to: 'reception@diamondclinic.bg',
}

const LEAD = {
  name: 'Мария Иванова Петрова',
  email: 'maria@example.bg',
  phone_e164: '+359888112233',
}

/** Captures what would have been sent, so nothing leaves the test. */
function captureSend() {
  const sent: { body: any }[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (_url: string, init: any) => {
    sent.push({ body: JSON.parse(init.body) })
    return { ok: true, status: 200 } as Response
  }) as typeof fetch
  return {
    sent,
    restore: () => {
      globalThis.fetch = original
    },
  }
}

test('a client with no sending identity sends nothing at all', async () => {
  process.env.RESEND_API_KEY = 'test-key'
  const capture = captureSend()
  try {
    await sendLeadConfirmation({
      organization: { ...ORG, patient_email_from: null },
      lead: LEAD,
    })
    // Until a sending domain is verified, mail would land in spam and damage the
    // reputation of whichever domain did send it. Silence is the correct state.
    assert.equal(capture.sent.length, 0)
  } finally {
    capture.restore()
  }
})

test('a lead who gave no email address is not emailed', async () => {
  process.env.RESEND_API_KEY = 'test-key'
  const capture = captureSend()
  try {
    await sendLeadConfirmation({ organization: ORG, lead: { ...LEAD, email: null } })
    assert.equal(capture.sent.length, 0)
  } finally {
    capture.restore()
  }
})

test('the confirmation comes from the clinic, and replies reach the clinic', async () => {
  process.env.RESEND_API_KEY = 'test-key'
  const capture = captureSend()
  try {
    await sendLeadConfirmation({ organization: ORG, lead: LEAD })
    assert.equal(capture.sent.length, 1)
    const body = capture.sent[0].body
    assert.equal(body.from, 'Diamond Clinic <hello@send.diamondclinic.bg>')
    assert.deepEqual(body.to, ['maria@example.bg'])
    assert.equal(body.reply_to, 'reception@diamondclinic.bg')
  } finally {
    capture.restore()
  }
})

test('it greets by given name only and says when the call will come', async () => {
  process.env.RESEND_API_KEY = 'test-key'
  const capture = captureSend()
  try {
    await sendLeadConfirmation({ organization: ORG, lead: LEAD })
    const html = capture.sent[0].body.html as string
    assert.match(html, /Мария/)
    // "Здравейте, Мария Иванова Петрова" reads like a summons, not a clinic.
    assert.doesNotMatch(html, /Иванова Петрова/)
    assert.match(html, /\+359888112233/)
  } finally {
    capture.restore()
  }
})

test('an English client gets English', async () => {
  process.env.RESEND_API_KEY = 'test-key'
  const capture = captureSend()
  try {
    await sendLeadConfirmation({ organization: { ...ORG, locale: 'en' }, lead: LEAD })
    const body = capture.sent[0].body
    assert.equal(body.subject, 'We have received your enquiry')
    assert.match(body.html as string, /within one working day/)
  } finally {
    capture.restore()
  }
})

test('a Resend outage never reaches the caller', async () => {
  process.env.RESEND_API_KEY = 'test-key'
  const original = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('network down')
  }) as typeof fetch
  try {
    // Lead capture must survive anything the email path does.
    await sendLeadConfirmation({ organization: ORG, lead: LEAD })
  } finally {
    globalThis.fetch = original
  }
})

const settingsForm = (over: Record<string, string> = {}) => {
  const form = new FormData()
  const base: Record<string, string> = {
    client_type: 'lead_generation',
    industry: 'dental',
    locale: 'bg',
    default_phone_country: 'BG',
    currency: 'EUR',
    timezone: 'Europe/Sofia',
    ...over,
  }
  for (const [key, value] of Object.entries(base)) form.set(key, value)
  return form
}

test('an empty sender is stored as null rather than an empty string', () => {
  const settings = organizationSettings(settingsForm())
  assert.equal(settings.patient_email_from, null)
  assert.equal(settings.patient_email_reply_to, null)
})

test('both a bare address and a named sender are accepted', () => {
  assert.equal(
    organizationSettings(settingsForm({ patient_email_from: 'hello@send.diamondclinic.bg' }))
      .patient_email_from,
    'hello@send.diamondclinic.bg',
  )
  assert.equal(
    organizationSettings(
      settingsForm({ patient_email_from: 'Diamond Clinic <hello@send.diamondclinic.bg>' }),
    ).patient_email_from,
    'Diamond Clinic <hello@send.diamondclinic.bg>',
  )
})

test('a malformed sender is refused before it can bounce for every patient', () => {
  assert.throws(() => organizationSettings(settingsForm({ patient_email_from: 'not-an-address' })))
  assert.throws(() =>
    organizationSettings(settingsForm({ patient_email_reply_to: 'Name <a@b.bg>' })),
  )
})

import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { notifyNewLead } from '../lib/notify'

/*
 * The clinic rings from this email, so what it carries is behaviour worth
 * pinning: every answer the page sent, the campaign, and the individual ad.
 * Synthetic lead only.
 */

const realFetch = globalThis.fetch
let sent: { subject: string; html: string } | null = null

beforeEach(() => {
  sent = null
  process.env.NOTIFICATION_RESEND_API_KEY = 're_test'
  process.env.NOTIFICATION_FROM_EMAIL = 'alerts@example.test'
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    sent = JSON.parse(String(init?.body))
    return new Response('{}', { status: 200 })
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
})

const organization = {
  slug: 'test-clinic',
  name: 'Test Clinic',
  notification_email: 'frontdesk@example.test',
  timezone: 'Europe/Sofia',
  locale: 'bg',
}

const lead = {
  id: '00000000-0000-0000-0000-000000000001',
  name: 'Тест Пациент',
  phone_e164: '+359880000000',
  email: 'test@example.test',
  utm_source: 'facebook',
  utm_campaign: 'invisalign_leads_test01',
  utm_content: '07_health_not_aesthetic',
  qualification: {
    funnel: 'Invisalign страница',
    main_problem: 'Криви или струпани зъби',
    timing: 'До 3 месеца',
    quiz_score: '9',
    quiz_source: 'lp_v1',
  },
}

test('the alert names the campaign and the individual ad', async () => {
  await notifyNewLead({ organization, lead } as Parameters<typeof notifyNewLead>[0])
  assert.ok(sent)
  assert.match(sent.html, /Кампания/)
  assert.match(sent.html, /facebook · invisalign_leads_test01/)
  assert.match(sent.html, /Реклама/)
  assert.match(sent.html, /07_health_not_aesthetic/)
})

test('every answer is in the alert; the score is not', async () => {
  await notifyNewLead({ organization, lead } as Parameters<typeof notifyNewLead>[0])
  assert.ok(sent)
  assert.match(sent.html, /Криви или струпани зъби/)
  assert.match(sent.html, /До 3 месеца/)
  assert.match(sent.html, /Invisalign страница/)
  assert.doesNotMatch(sent.html, /quiz|Quiz/)
})

test('a lead with no ad tag shows a dash, not a blank', async () => {
  await notifyNewLead({
    organization,
    lead: { ...lead, utm_content: null },
  } as Parameters<typeof notifyNewLead>[0])
  assert.ok(sent)
  assert.match(sent.html, /Реклама<\/td><td[^>]*><strong>—/)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { validateLeadPayload } from '../lib/validate.ts'

const identifiers = {
  fbclid: 'fb-click',
  gclid: 'google-click',
  gbraid: 'google-app-web',
  wbraid: 'google-web-app',
  ttclid: 'tiktok-click',
  msclkid: 'microsoft-click',
  fbp: 'should-not-hide-in-json',
  fbc: 'should-not-hide-in-json',
}

function payload(consentMarketing: boolean) {
  return {
    name: 'Maria Testova',
    phone: '0888 123 456',
    consent_privacy: true,
    consent_marketing: consentMarketing,
    fbp: 'fb.1.browser',
    fbc: 'fb.1.click',
    first_touch: { utm_source: 'meta', ...identifiers },
    last_touch: { utm_campaign: 'aligners', ...identifiers },
  }
}

test('marketing consent preserves click identity for later conversion matching', () => {
  const result = validateLeadPayload(payload(true))
  assert.equal(result.ok, true)
  if (!result.ok) return

  assert.equal(result.lead.fbp, 'fb.1.browser')
  assert.equal(result.lead.fbc, 'fb.1.click')
  assert.equal(result.lead.last_touch.gbraid, 'google-app-web')
  assert.equal(result.lead.first_touch.fbclid, 'fb-click')
})

test('no marketing consent removes identifiers from columns and touch JSON', () => {
  const result = validateLeadPayload(payload(false))
  assert.equal(result.ok, true)
  if (!result.ok) return

  assert.equal(result.lead.fbp, null)
  assert.equal(result.lead.fbc, null)
  assert.equal(result.lead.first_touch.utm_source, 'meta')
  assert.equal(result.lead.last_touch.utm_campaign, 'aligners')

  for (const key of Object.keys(identifiers)) {
    assert.equal(result.lead.first_touch[key], undefined)
    assert.equal(result.lead.last_touch[key], undefined)
  }
})

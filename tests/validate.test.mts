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

/*
 * Qualification: landing-page quiz answers. Stored for the clinic, never sent
 * to an ad platform, so the rules that matter are about what a page we do not
 * control is allowed to put in the row.
 */
function withQualification(qualification: unknown, consentMarketing = true) {
  const result = validateLeadPayload({ ...payload(consentMarketing), qualification })
  assert.equal(result.ok, true)
  return result.ok ? result.lead.qualification : null
}

test('qualification keeps a flat map of answers', () => {
  assert.deepEqual(withQualification({ main_problem: 'Криви зъби', timing: '3_months' }), {
    main_problem: 'Криви зъби',
    timing: '3_months',
  })
})

test('qualification is kept without marketing consent', () => {
  // These are the clinic's own intake answers. Marketing consent governs
  // advertising identifiers, not whether a clinic may keep what a patient said.
  assert.deepEqual(withQualification({ timing: '3_months' }, false), { timing: '3_months' })
})

test('qualification is absent rather than empty when nothing was asked', () => {
  assert.equal(withQualification(undefined), null)
  assert.equal(withQualification({}), null)
  assert.equal(withQualification({ blank: '' }), null)
  assert.equal(withQualification('not an object'), null)
  assert.equal(withQualification(['array']), null)
})

test('qualification rejects anything that is not a string value', () => {
  assert.deepEqual(withQualification({ score: 12, ok: true, nested: { a: 1 }, kept: 'yes' }), {
    kept: 'yes',
  })
})

test('qualification strips punctuation from keys and drops keys left empty', () => {
  assert.deepEqual(withQualification({ 'main-problem!': 'x', '???': 'y' }), { mainproblem: 'x' })
})

test('qualification caps how much a page can push into the row', () => {
  const many = Object.fromEntries(
    Array.from({ length: 40 }, (_, index) => [`q${index}`, 'a'.repeat(500)]),
  )
  const stored = withQualification(many) ?? {}
  assert.equal(Object.keys(stored).length, 24)
  assert.equal(Object.values(stored)[0]?.length, 300)
})

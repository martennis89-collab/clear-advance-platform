import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_PASSWORD_BYTES,
  MIN_PASSWORD_LENGTH,
  checkNewPassword,
  needsPasswordChange,
} from '../lib/password.ts'

const good = 'a-long-enough-passphrase'

test('accepts a long enough password that matches its confirmation', () => {
  assert.equal(checkNewPassword({ current: 'Ca!old', next: good, confirm: good }), null)
})

test('requires the current password', () => {
  assert.equal(checkNewPassword({ current: '', next: good, confirm: good }), 'current_missing')
})

test('rejects passwords shorter than the minimum', () => {
  const short = 'x'.repeat(MIN_PASSWORD_LENGTH - 1)
  assert.equal(checkNewPassword({ current: 'old', next: short, confirm: short }), 'too_short')
  const exact = 'x'.repeat(MIN_PASSWORD_LENGTH)
  assert.equal(checkNewPassword({ current: 'old', next: exact, confirm: exact }), null)
})

test('rejects passwords bcrypt would silently truncate', () => {
  const tooLong = 'x'.repeat(MAX_PASSWORD_BYTES + 1)
  assert.equal(checkNewPassword({ current: 'old', next: tooLong, confirm: tooLong }), 'too_long')
  // Multi-byte characters count as bytes, not characters: 40 Cyrillic letters is 80 bytes.
  const cyrillic = 'я'.repeat(40)
  assert.equal(checkNewPassword({ current: 'old', next: cyrillic, confirm: cyrillic }), 'too_long')
})

test('rejects a confirmation that does not match', () => {
  assert.equal(checkNewPassword({ current: 'old', next: good, confirm: `${good}!` }), 'mismatch')
})

test('rejects keeping the same password', () => {
  assert.equal(checkNewPassword({ current: good, next: good, confirm: good }), 'same_as_current')
})

test('only an explicit true app_metadata flag forces a password change', () => {
  assert.equal(needsPasswordChange({ must_change_password: true }), true)
  assert.equal(needsPasswordChange({ must_change_password: false }), false)
  assert.equal(needsPasswordChange({ must_change_password: 'true' }), false)
  assert.equal(needsPasswordChange({}), false)
  assert.equal(needsPasswordChange(null), false)
  assert.equal(needsPasswordChange(undefined), false)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { formatMoney, parseAmountToMinor } from '../lib/money.ts'

test('accepts the ways a person actually types a treatment value', () => {
  assert.equal(parseAmountToMinor('4000'), 400000)
  assert.equal(parseAmountToMinor('4000.50'), 400050)
  // Bulgarian keyboard: comma decimal, space thousands.
  assert.equal(parseAmountToMinor('4 000,50'), 400050)
  assert.equal(parseAmountToMinor('4 000,50'), 400050)
  // English grouping.
  assert.equal(parseAmountToMinor('4,000.50'), 400050)
  // A lone separator with three digits after it groups thousands, not decimals.
  assert.equal(parseAmountToMinor('4,000'), 400000)
  assert.equal(parseAmountToMinor('4.000'), 400000)
})

test('rejects anything that would store a wrong conversion value', () => {
  assert.equal(parseAmountToMinor(''), null)
  assert.equal(parseAmountToMinor('0'), null)
  assert.equal(parseAmountToMinor('-500'), null)
  assert.equal(parseAmountToMinor('abc'), null)
  assert.equal(parseAmountToMinor('4000.505'), null)
  assert.equal(parseAmountToMinor('4000 EUR'), null)
})

test('parsing is exact, because the value becomes an ad platform bid signal', () => {
  // 0.1 + 0.2 territory: the classic float error must not reach the database.
  assert.equal(parseAmountToMinor('1234.35'), 123435)
  assert.equal(parseAmountToMinor('0.07'), 7)
  assert.equal(parseAmountToMinor('19.99'), 1999)
})

test('formats minor units back for display', () => {
  assert.match(formatMoney(400000, 'EUR', 'bg-BG'), /4\s?000/)
  assert.match(formatMoney(400000, 'EUR', 'en-GB'), /4,000/)
  // Intl accepts any well-formed three-letter code, so an unfamiliar currency
  // still renders in the viewer's locale rather than throwing.
  assert.match(formatMoney(1999, 'ZZZ', 'bg-BG'), /19,99/)
  assert.match(formatMoney(1999, 'ZZZ', 'bg-BG'), /ZZZ/)
})

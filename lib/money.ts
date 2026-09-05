/**
 * Money handling.
 *
 * Amounts are stored as integer minor units and never as floats: a treatment
 * value that drifts by a cent through binary rounding becomes a conversion
 * value we send to Meta and Google, so it has to be exact.
 *
 * Two decimal places are assumed. Every currency Clear Advance serves (BGN,
 * EUR, and the majors) has them; a zero-decimal currency such as JPY would need
 * this revisited, and there is no client asking for one.
 */

const MINOR_UNITS = 100

/**
 * Parse what a person actually types into minor units.
 *
 * Accepts "4000", "4000.50", "4 000,50" and "4,000.50" - Bulgarian keyboards
 * produce a comma decimal separator and space thousands separators, English
 * ones the reverse, and reception staff should not have to care.
 */
export function parseAmountToMinor(input: string): number | null {
  if (typeof input !== 'string') return null

  // Strip spaces, including the non-breaking kind Intl and spreadsheets emit.
  const cleaned = input.replace(/[\s  ]/g, '')
  if (!cleaned) return null
  if (!/^\d[\d.,]*$/.test(cleaned)) return null

  const lastComma = cleaned.lastIndexOf(',')
  const lastDot = cleaned.lastIndexOf('.')

  let normalised: string
  if (lastComma === -1 && lastDot === -1) {
    normalised = cleaned
  } else {
    // Whichever separator comes last is the decimal one; the other groups
    // thousands. A lone separator with three digits after it ("4,000") is a
    // thousands separator, not a decimal.
    const decimalAt = Math.max(lastComma, lastDot)
    const decimals = cleaned.length - decimalAt - 1
    const digitsBefore = cleaned.slice(0, decimalAt).replace(/[.,]/g, '').length
    // "4.000" is four thousand; "4000.505" is a typo. A lone separator groups
    // thousands only when what precedes it could actually be one group.
    if (decimals === 3 && (lastComma === -1 || lastDot === -1) && digitsBefore <= 3) {
      normalised = cleaned.replace(/[.,]/g, '')
    } else if (decimals > 2) {
      return null
    } else {
      normalised =
        cleaned.slice(0, decimalAt).replace(/[.,]/g, '') + '.' + cleaned.slice(decimalAt + 1)
    }
  }

  const value = Number(normalised)
  if (!Number.isFinite(value) || value <= 0) return null

  const minor = Math.round(value * MINOR_UNITS)
  // Comfortably above any dental treatment, and well inside a bigint.
  if (minor > 1_000_000_000_000) return null
  return minor
}

export function formatMoney(minor: number, currency: string, locale = 'bg-BG'): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      maximumFractionDigits: 2,
    }).format(minor / MINOR_UNITS)
  } catch {
    // Unknown currency code - still show the number rather than nothing.
    return `${(minor / MINOR_UNITS).toFixed(2)} ${currency}`
  }
}

export function sumMinor(amounts: readonly number[]): number {
  return amounts.reduce((total, amount) => total + amount, 0)
}

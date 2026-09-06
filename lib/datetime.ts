/**
 * A `datetime-local` input gives us "2026-09-10T14:30" with no zone. The clinic
 * means that wall-clock time in their own timezone, so we resolve it there
 * rather than in whatever zone the server happens to run in.
 */
export function zonedLocalToUtcIso(local: string, timeZone: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null

  // Read the string as if it were UTC, then measure how far that instant is
  // from the same wall-clock reading in the target zone, and correct by it.
  const asIfUtc = new Date(`${local}:00Z`)
  if (Number.isNaN(asIfUtc.getTime())) return null

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })

  const parts: Record<string, number> = {}
  for (const part of formatter.formatToParts(asIfUtc)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value)
  }

  const zonedReading = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    // Intl renders midnight as 24 in some environments.
    parts.hour % 24,
    parts.minute,
    parts.second,
  )

  const offset = zonedReading - asIfUtc.getTime()
  return new Date(asIfUtc.getTime() - offset).toISOString()
}

/** Format an instant for the value/max attribute of a datetime-local input. */
export function utcIsoToZonedLocalInput(iso: string, timeZone: string): string | null {
  const instant = new Date(iso)
  if (Number.isNaN(instant.getTime())) return null

  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
  const parts: Record<string, string> = {}
  for (const part of formatter.formatToParts(instant)) {
    if (part.type !== 'literal') parts[part.type] = part.value
  }

  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`
}

/** Business facts cannot happen after the instant at which they are recorded. */
export function isFutureInstant(iso: string, nowMs = Date.now()): boolean {
  const instantMs = Date.parse(iso)
  return !Number.isFinite(instantMs) || instantMs > nowMs
}

/** Bulgarian-facing date and time, rendered in the organisation's timezone. */
export function formatBg(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('bg-BG', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  }).format(new Date(iso))
}

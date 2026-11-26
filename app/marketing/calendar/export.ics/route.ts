import { getMarketingContext } from '@/lib/marketing/access'
import { list } from '@/lib/marketing/service'
import { addDays, sofiaToday } from '../../tasks/shared'
import { gatherEvents } from '../events'

export const dynamic = 'force-dynamic'

/**
 * The calendar as an iCalendar file (RFC 5545), for the same client and owner
 * filters as the page: all-day events from 30 days back to a year ahead.
 *
 * It is a file made when asked for, behind the same sign-in as the page. There
 * is no secret feed address, so a calendar application cannot subscribe to it
 * unattended; that is deliberate, because a link that works without signing in
 * would be a way into the workspace.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** TEXT values escape backslash, semicolon, comma and newline (RFC 5545 section 3.3.11). */
const escape = (s: string): string => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')

/** Lines are at most 75 octets; a longer one continues on the next line after a single space. Split on characters so no UTF-8 sequence is cut. */
function fold(line: string): string {
  const encoder = new TextEncoder()
  const out: string[] = []
  let current = ''
  let size = 0
  for (const char of line) {
    const bytes = encoder.encode(char).length
    if (size + bytes > (out.length ? 74 : 75)) {
      out.push(current)
      current = ''
      size = 0
    }
    current += char
    size += bytes
  }
  out.push(current)
  return out.join('\r\n ')
}

const compact = (day: string) => day.replaceAll('-', '')

export async function GET(request: Request) {
  const context = await getMarketingContext()
  // Signed out or not marketing staff: there is nothing here to confirm to them.
  if (typeof context === 'string') return new Response('Not found', { status: 404 })
  const { db, session } = context
  const url = new URL(request.url)

  const code = url.searchParams.get('client')
  const clients = await list<{ id: string; code: string; name: string }>(db.from('mkt_clients').select('id, code, name'), 'clients')
  const client = code ? clients.find((c) => c.code === code) ?? null : null
  if (code && !client) return new Response('Not found', { status: 404 })
  const ownerParam = url.searchParams.get('owner')
  const owner = ownerParam === 'me' ? session.id : ownerParam && UUID.test(ownerParam) ? ownerParam : null

  const today = sofiaToday()
  const events = await gatherEvents(db, { from: addDays(today, -30), to: addDays(today, 365), clientId: client?.id, ownerId: owner })
  const clientOf = new Map(clients.map((c) => [c.id, c.name]))
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ClearAdvance//Marketing OS//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escape(`ClearAdvance Marketing${client ? ` - ${client.name}` : ''}`)}`,
    ...events.flatMap((e) => {
      const clientName = e.clientId ? clientOf.get(e.clientId) : null
      return [
        'BEGIN:VEVENT',
        `UID:${e.key}@marketing.clearadvance`,
        `DTSTAMP:${stamp}`,
        // All-day: a DATE start and an exclusive DATE end on the following day.
        `DTSTART;VALUE=DATE:${compact(e.day)}`,
        `DTEND;VALUE=DATE:${compact(addDays(e.day, 1))}`,
        `SUMMARY:${escape(`${e.label}: ${e.title}${clientName ? ` (${clientName})` : ''}`)}`,
        `DESCRIPTION:${escape(`${e.label}${clientName ? ` for ${clientName}` : ''}${e.repeats ? `. Repeats ${e.repeats}; shown at its next occurrence` : ''}${e.done ? '. Done' : ''}.\n${url.origin}${e.href}`)}`,
        `URL:${url.origin}${e.href}`,
        `CATEGORIES:${escape(e.label)}`,
        'TRANSP:TRANSPARENT',
        ...(e.done ? ['STATUS:CONFIRMED'] : []),
        'END:VEVENT',
      ]
    }),
    'END:VCALENDAR',
  ]

  return new Response(lines.map(fold).join('\r\n') + '\r\n', {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="clearadvance-marketing${client ? `-${client.code.toLowerCase().replace(/[^a-z0-9-]/g, '')}` : ''}.ics"`,
      'Cache-Control': 'private, no-store',
    },
  })
}

import Link from 'next/link'
import { notFound } from 'next/navigation'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

/**
 * One conversation, as the visitor had it: what they asked, what the assistant
 * answered, and what they did (opened the form, sent an enquiry, left).
 *
 * Read-only, platform admins only - the query runs as the signed-in user, and
 * the row-level policy on assistant_events is what decides, not this page.
 * Phone numbers and e-mail addresses were removed before the text was stored;
 * the record is deleted with its session 30 days after the conversation.
 */

interface EventRow {
  id: number
  created_at: string
  kind: 'visitor' | 'assistant' | 'action'
  name: string | null
  body: string | null
  meta: Record<string, unknown>
}

const ACTION_LABELS: Record<string, string> = {
  suggestion_clicked: 'Clicked a suggested question',
  cta_clicked: 'Clicked “request a consultation”',
  form_opened: 'Opened the enquiry form',
  form_cancelled: 'Closed the enquiry form without sending',
  lead_submitted: 'Sent an enquiry',
  lead_failed: 'Tried to send an enquiry - it failed on our side',
  closed: 'Closed the chat',
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function AdminAssistantConversationPage({
  params,
}: {
  params: Promise<{ slug: string; id: string }>
}) {
  const { slug, id } = await params
  if (!UUID.test(id)) notFound()
  const supabase = await createSupabaseServerClient()

  const { data: organization } = await supabase
    .from('organizations')
    .select('id, name, slug, timezone')
    .eq('slug', slug)
    .maybeSingle()
  if (!organization) notFound()

  // Scoped to this client as well as by id: a session id from another client's
  // page must not open here.
  const { data: session } = await supabase
    .from('assistant_sessions')
    .select('id, mode, created_at, last_seen_at, message_count, signals, knowledge_gaps, cta_shown, lead_id')
    .eq('id', id)
    .eq('organization_id', organization.id)
    .maybeSingle()
  if (!session) notFound()

  const { data: eventRows } = await supabase
    .from('assistant_events')
    .select('id, created_at, kind, name, body, meta')
    .eq('session_id', session.id)
    .order('id')
  const events = (eventRows ?? []) as EventRow[]

  const timeZone = organization.timezone || 'Europe/Sofia'
  const time = (value: string) =>
    new Date(value).toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const day = (value: string) =>
    new Date(value).toLocaleDateString('en-GB', { timeZone, day: 'numeric', month: 'short', year: 'numeric' })

  const muted = 'text-[var(--color-muted)]'
  const panel = 'rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5'
  const signals = Object.entries((session.signals ?? {}) as Record<string, unknown>)

  return (
    <section className="flex flex-col gap-6">
      <div>
        <Link href={`/admin/clients/${slug}/assistant`} className={`text-xs underline underline-offset-4 ${muted}`}>
          {organization.name} · Chat assistant
        </Link>
        <h1 className="mt-2 text-lg font-medium tracking-tight">
          Conversation <span className={muted}>· {day(session.created_at)}, {time(session.created_at)}</span>
        </h1>
      </div>

      <div className={panel}>
        <dl className="grid grid-cols-[13rem_1fr] gap-y-2 text-sm">
          <dt className={muted}>Who</dt>
          <dd>{session.mode === 'preview' ? 'Operator preview (test)' : 'Visitor on the page'}</dd>
          <dt className={muted}>Messages</dt>
          <dd>
            {session.message_count} · {session.knowledge_gaps} unanswered
          </dd>
          <dt className={muted}>Outcome</dt>
          <dd>
            {session.lead_id
              ? 'Sent an enquiry - it is in the client’s leads, marked “Чат”'
              : session.cta_shown
                ? 'Was offered a consultation, did not enquire'
                : 'No enquiry'}
          </dd>
          <dt className={muted}>Noted about the visitor</dt>
          <dd>
            {signals.length
              ? signals.map(([key, value]) => `${key}: ${String(value)}`).join(' · ')
              : 'nothing'}
          </dd>
        </dl>
      </div>

      <div className={panel}>
        <h2 className="text-sm font-medium">What happened</h2>
        <p className={`mt-2 text-sm ${muted}`}>
          Times are {timeZone}. Phone numbers and e-mail addresses the visitor typed were removed before storage.
          This record is deleted 30 days after the conversation.
        </p>
        {events.length === 0 ? (
          <p className={`mt-4 text-sm ${muted}`}>
            Nothing was recorded: the visitor accepted the notice and did not write or click anything.
          </p>
        ) : (
          <ol className="mt-4 flex flex-col gap-3 text-sm">
            {events.map((event) => {
              if (event.kind === 'action') {
                const from = typeof event.meta.from === 'string' ? ` (${event.meta.from})` : ''
                return (
                  <li key={event.id} className={`text-xs ${muted}`}>
                    {time(event.created_at)} · {ACTION_LABELS[event.name ?? ''] ?? event.name}
                    {from}
                  </li>
                )
              }
              const visitor = event.kind === 'visitor'
              return (
                <li key={event.id} className={visitor ? 'ml-auto max-w-[80%]' : 'mr-auto max-w-[80%]'}>
                  <div className={`text-xs ${muted}`}>
                    {time(event.created_at)} · {visitor ? 'Visitor' : 'Assistant'}
                    {event.meta.gap === true ? ' · no approved answer' : ''}
                    {event.meta.degraded === true ? ' · model unavailable, fixed reply' : ''}
                    {event.meta.offered === true ? ' · offered a consultation' : ''}
                  </div>
                  <p
                    className={`mt-1 whitespace-pre-wrap rounded border border-[var(--color-line)] p-3 ${
                      visitor ? 'bg-[var(--color-line)]/40' : ''
                    }`}
                  >
                    {event.body}
                  </p>
                </li>
              )
            })}
          </ol>
        )}
      </div>
    </section>
  )
}

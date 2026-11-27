import Link from 'next/link'
import type { SessionUser } from '@/lib/auth'
import { BUTTON_PRIMARY, Empty, Field, LINK, Panel, TEXTAREA, Tag, fmtWhen } from '@/components/marketing/ui'
import { hrefFor } from '@/lib/marketing/links'
import { list, type Db } from '@/lib/marketing/service'
import type { Activity, Client } from '@/lib/marketing/types'
import { addComment } from '../actions'
import { people } from '../load'

interface Comment { id: string; body: string; author_id: string | null; created_at: string }

const LINKABLE = new Set(['brief', 'asset', 'campaign', 'experiment', 'task', 'report', 'knowledge', 'research'])
const ACTOR: Record<Activity['actor_kind'], string> = { user: '', automation: 'Automation', sync: 'Sync', ai: 'AI suggestion' }

/** "client.treatment_assigned" -> "Client: treatment assigned". */
function sentence(action: string): string {
  const [subject, ...rest] = action.split('.')
  const words = (s: string) => s.replaceAll('_', ' ')
  return `${words(subject).charAt(0).toUpperCase()}${words(subject).slice(1)}${rest.length ? `: ${words(rest.join(' '))}` : ''}`
}

/** The codes an audit row carries, as "key value" pairs. They are codes and counts by construction; nothing else is stored there. */
function detail(d: Record<string, unknown>): string {
  return Object.entries(d ?? {})
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${k.replaceAll('_', ' ')} ${Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(' · ')
}

/** Notes people wrote about the client, and the record of what was done to it. */
export async function NotesTab({ db, client, writable, session }: { db: Db; client: Client; writable: boolean; session: SessionUser }) {
  const [comments, activity] = await Promise.all([
    list<Comment>(db.from('mkt_comments').select('id, body, author_id, created_at').eq('entity_type', 'client').eq('entity_id', client.id).order('created_at', { ascending: false }).limit(200), 'comments'),
    list<Activity>(db.from('mkt_activity').select('*').eq('client_id', client.id).order('created_at', { ascending: false }).limit(100), 'activity'),
  ])
  const names = new Map((await people(db, session.id, session.email, [...comments.map((c) => c.author_id), ...activity.map((a) => a.actor_id)])).map((p) => [p.id, p.label]))
  const who = (id: string | null) => (id ? names.get(id) ?? `Staff ${id.slice(0, 8)}` : 'Someone no longer on the team')

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Panel title="Notes" note="Anything the team should know about this client. Do not record patient details here.">
        {writable ? (
          <form action={addComment} className="mb-4 flex flex-col gap-2">
            <input type="hidden" name="client_id" value={client.id} />
            <input type="hidden" name="code" value={client.code} />
            <Field label="Add a note">
              <textarea name="body" required className={TEXTAREA} />
            </Field>
            <div><button type="submit" className={BUTTON_PRIMARY}>Add note</button></div>
          </form>
        ) : null}
        {comments.length === 0 ? (
          <Empty>No notes yet. Notes are for context that does not belong to one brief or campaign: how the clinic likes to work, what was agreed on a call.</Empty>
        ) : (
          <ul className="flex flex-col divide-y divide-[var(--color-line)]">
            {comments.map((c) => (
              <li key={c.id} className="py-3 first:pt-0 last:pb-0">
                <p className="text-xs text-[var(--color-muted)]">{who(c.author_id)} · {fmtWhen(c.created_at)}</p>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm">{c.body}</p>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="Activity" note="The newest 100 recorded changes for this client. The record is append-only.">
        {activity.length === 0 ? (
          <Empty>Nothing recorded yet. Every change to this client and its work is written here as it happens.</Empty>
        ) : (
          <ol className="flex flex-col divide-y divide-[var(--color-line)] text-sm">
            {activity.map((a) => {
              const href = a.entity_type && a.entity_id && LINKABLE.has(a.entity_type) ? hrefFor(a.entity_type, a.entity_id) : null
              const codes = detail(a.detail)
              return (
                <li key={a.id} className="py-2 first:pt-0 last:pb-0">
                  <p>
                    {a.actor_kind !== 'user' ? <><Tag tone="info">{ACTOR[a.actor_kind]}</Tag>{' '}</> : null}
                    {href ? <Link href={href} className={LINK}>{sentence(a.action)}</Link> : sentence(a.action)}
                  </p>
                  <p className="text-xs text-[var(--color-muted)]">
                    {fmtWhen(a.created_at)}{a.actor_kind === 'user' ? ` · ${who(a.actor_id)}` : ''}{codes ? ` · ${codes}` : ''}
                  </p>
                </li>
              )
            })}
          </ol>
        )}
      </Panel>
    </div>
  )
}

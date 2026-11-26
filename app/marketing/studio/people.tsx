import { BUTTON, TEXTAREA, fmtWhen } from '@/components/marketing/ui'
import { peopleNames } from '@/lib/marketing/people'
import type { Db } from '@/lib/marketing/service'

/**
 * Who wrote or made something, for display. `profiles` is readable by the
 * person themselves and by platform admins only, so for other marketing staff
 * a colleague's name may not come back; the screen then says "A colleague"
 * rather than showing an id nobody can read.
 */
export async function namesOf(db: Db, ids: (string | null | undefined)[], selfId: string): Promise<(id: string | null | undefined) => string> {
  const wanted = [...new Set(ids.filter((x): x is string => Boolean(x)))]
  const names = new Map<string, string>()
  if (wanted.length) {
    for (const [id, name] of await peopleNames(db)) names.set(id, name)
    const { data } = await db.from('profiles').select('id, email, full_name').in('id', wanted)
    for (const row of (data ?? []) as { id: string; email: string | null; full_name: string | null }[]) if (row.full_name || row.email) names.set(row.id, row.full_name || row.email || '')
  }
  return (id) => (!id ? 'Unknown' : id === selfId ? 'You' : names.get(id) || 'A colleague')
}

export interface CommentRow { id: string; body: string; author_id: string | null; created_at: string }

/** The comment thread every record page shares: oldest first, then the box to add one. */
export function Comments({ comments, nameOf, action, entityId, canWrite }: {
  comments: CommentRow[]; nameOf: (id: string | null) => string; action: (form: FormData) => Promise<void>; entityId: string; canWrite: boolean
}) {
  return (
    <div className="flex flex-col gap-3">
      {comments.length ? (
        <ul className="flex flex-col gap-3">
          {comments.map((c) => (
            <li key={c.id} className="border-l-2 border-[var(--color-line)] pl-3">
              <p className="text-xs text-[var(--color-muted)]">{nameOf(c.author_id)} · {fmtWhen(c.created_at)}</p>
              <p className="mt-0.5 whitespace-pre-wrap break-words text-sm">{c.body}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-[var(--color-muted)]">No comments yet.</p>
      )}
      {canWrite ? (
        <form action={action} className="flex flex-col gap-2">
          <input type="hidden" name="id" value={entityId} />
          <label className="flex flex-col gap-1 text-xs font-medium text-[var(--color-muted)]">
            Add a comment
            <textarea name="body" required maxLength={4000} rows={2} className={TEXTAREA} />
          </label>
          <div><button type="submit" className={BUTTON}>Comment</button></div>
        </form>
      ) : null}
    </div>
  )
}

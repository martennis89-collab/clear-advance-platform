import Link from 'next/link'
import { markNotificationsRead } from '@/app/marketing/shell-actions'
import { BUTTON, Empty, LINK, Notice, PageHeader, Tag, fmtWhen } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { list } from '@/lib/marketing/service'

export const dynamic = 'force-dynamic'

type Row = { id: string; title: string; href: string | null; kind: string; read_at: string | null; created_at: string }

export default async function Notifications({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const [{ db, session }, q] = await Promise.all([requireMarketing(), searchParams])
  const rows = await list<Row>(db.from('mkt_notifications').select('id, title, href, kind, read_at, created_at').eq('user_id', session.id).order('created_at', { ascending: false }).limit(200), 'notifications')
  // Unread first, each group newest first.
  const unread = rows.filter((r) => !r.read_at)
  const read = rows.filter((r) => r.read_at)
  // A notification's link was written by a colleague's action; only ever follow it inside the Marketing OS.
  const safe = (href: string | null) => (href && href.startsWith('/marketing') && !href.startsWith('//') && !href.includes('://') ? href : null)

  const Item = (r: Row) => {
    const href = safe(r.href)
    return (
      <li key={r.id} className="flex flex-wrap items-baseline gap-2 border-b border-[var(--color-line)] px-4 py-2.5 text-sm last:border-b-0">
        {r.read_at ? null : <Tag tone="info">New</Tag>}
        {r.kind && r.kind !== 'info' ? <Tag tone={r.kind === 'error' || r.kind === 'failed' ? 'stop' : 'quiet'}>{r.kind.replaceAll('_', ' ')}</Tag> : null}
        <span className={`min-w-0 flex-1 break-words ${r.read_at ? 'text-[var(--color-muted)]' : 'font-medium'}`}>
          {href ? <Link href={href} className={LINK}>{r.title}</Link> : r.title}
        </span>
        <time dateTime={r.created_at} className="whitespace-nowrap text-xs text-[var(--color-muted)]">{fmtWhen(r.created_at)}</time>
      </li>
    )
  }

  return (
    <>
      <PageHeader
        title="Notifications"
        lead="What the Marketing OS has told you: work sent to you for review, failed connector runs, and reminders from the fixed automations. Only you see these."
        actions={unread.length ? (
          <form action={markNotificationsRead}>
            <input type="hidden" name="back" value="/marketing/notifications" />
            <button type="submit" className={BUTTON}>Mark all read</button>
          </form>
        ) : null}
      />
      <Notice error={q.error} ok={q.ok} />
      {rows.length ? (
        <>
          <section aria-label="Unread">
            <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">Unread ({unread.length})</h2>
            {unread.length ? <ul className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]">{unread.map(Item)}</ul> : <p className="text-sm text-[var(--color-muted)]">Nothing unread.</p>}
          </section>
          {read.length ? (
            <section aria-label="Read">
              <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">Earlier ({read.length})</h2>
              <ul className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]">{read.map(Item)}</ul>
            </section>
          ) : null}
          {rows.length === 200 ? <p className="text-xs text-[var(--color-muted)]">The most recent 200 are shown.</p> : null}
        </>
      ) : (
        <Empty action={<Link href="/marketing/tasks" className={BUTTON}>Open tasks and approvals</Link>}>
          You have no notifications. One arrives when something is sent to you for review or a connector run fails; your open work is under tasks and approvals.
        </Empty>
      )}
    </>
  )
}

import Link from 'next/link'
import type { ReactNode } from 'react'
import { signOut } from '@/app/login/actions'
import { ROLE_LABELS, type MktRole } from '@/lib/marketing/types'
import { CommandPalette } from './CommandPalette'
import { NavLinks, SaveViewButton } from './NavLinks'

/**
 * The Marketing OS frame: sixteen areas in six groups, so the sidebar reads as
 * a working day (today, clients, strategy, create, run, measure) rather than
 * as a list of features.
 */

export const NAV: { group: string; items: [string, string][] }[] = [
  { group: 'Today', items: [['/marketing', 'Command Centre'], ['/marketing/my-work', 'My work'], ['/marketing/tasks', 'Tasks & approvals'], ['/marketing/calendar', 'Calendar']] },
  { group: 'Clients', items: [['/marketing/clients', 'Clients'], ['/marketing/matrix', 'Coverage matrix'], ['/marketing/reconcile', 'Reconciliation']] },
  { group: 'Strategy', items: [['/marketing/intelligence', 'Marketing intelligence'], ['/marketing/playbooks', 'Treatment playbooks'], ['/marketing/research', 'Competitor intelligence'], ['/marketing/learnings', 'Learnings']] },
  { group: 'Create', items: [['/marketing/studio', 'Creative studio'], ['/marketing/library', 'Creative library']] },
  { group: 'Run', items: [['/marketing/campaigns', 'Campaigns'], ['/marketing/testing', 'Testing lab'], ['/marketing/import', 'Imports']] },
  { group: 'Measure', items: [['/marketing/performance', 'Performance'], ['/marketing/economics', 'Economics'], ['/marketing/reports', 'Reports']] },
  { group: 'Assist', items: [['/marketing/strategist', 'AI strategist']] },
  { group: 'System', items: [['/marketing/integrations', 'Integrations'], ['/marketing/settings', 'Settings']] },
]

export interface ShellProps {
  email: string | null
  role: MktRole
  isPlatformAdmin: boolean
  clients: { code: string; name: string }[]
  savedViews: { id: string; name: string; href: string }[]
  unread: number
  children: ReactNode
}

export function Shell({ email, role, isPlatformAdmin, clients, savedViews, unread, children }: ShellProps) {
  return (
    <div className="min-h-screen lg:flex">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-[var(--color-panel)] focus:px-3 focus:py-2 focus:text-sm">Skip to content</a>
      <aside className="border-b border-[var(--color-line)] bg-[var(--color-panel)] lg:sticky lg:top-0 lg:h-screen lg:w-56 lg:shrink-0 lg:overflow-y-auto lg:border-b-0 lg:border-r">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <Link href="/marketing" className="text-sm font-medium tracking-tight">
            ClearAdvance <span className="text-[var(--color-muted)]">Marketing OS</span>
          </Link>
          <Link href="/marketing/notifications" className="rounded border border-[var(--color-line)] px-1.5 py-0.5 text-[11px] lg:hidden">
            {unread ? `${unread} new` : 'Inbox'}
          </Link>
        </div>
        <div className="px-3 pb-2">
          <CommandPalette nav={NAV.flatMap((g) => g.items)} clients={clients} />
        </div>
        {clients.length ? (
          <details className="mx-3 mb-2 rounded border border-[var(--color-line)] text-sm">
            <summary className="cursor-pointer px-2.5 py-1.5 text-xs text-[var(--color-muted)]">Go to client</summary>
            <ul className="max-h-56 overflow-y-auto border-t border-[var(--color-line)] py-1">
              {clients.map((c) => (
                <li key={c.code}><Link href={`/marketing/clients/${c.code}`} className="block truncate px-2.5 py-1 hover:bg-[var(--color-page)]">{c.name}</Link></li>
              ))}
            </ul>
          </details>
        ) : null}
        <NavLinks nav={NAV} />
        {savedViews.length ? (
          <div className="hidden px-3 pb-3 lg:block">
            <p className="px-1 pb-1 text-[11px] font-medium uppercase tracking-wide text-[var(--color-muted)]">Saved views</p>
            <ul>
              {savedViews.map((v) => (
                <li key={v.id}><Link href={v.href} className="block truncate rounded px-2 py-1 text-sm hover:bg-[var(--color-page)]">{v.name}</Link></li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="hidden border-t border-[var(--color-line)] px-4 py-3 text-xs text-[var(--color-muted)] lg:block">
          <p className="truncate">{email}</p>
          <p>{ROLE_LABELS[role]}</p>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
            <Link href="/marketing/notifications" className="underline underline-offset-4">{unread ? `${unread} unread` : 'Notifications'}</Link>
            {isPlatformAdmin ? <Link href="/admin" className="underline underline-offset-4">Platform console</Link> : null}
            <Link href="/account/password" className="underline underline-offset-4">Password</Link>
            <form action={signOut}><button type="submit" className="underline underline-offset-4">Sign out</button></form>
          </div>
        </div>
      </aside>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-end gap-2 px-4 pt-3 sm:px-6">
          <SaveViewButton />
        </div>
        <main id="main" className="mx-auto flex min-w-0 max-w-7xl flex-col gap-5 px-4 pb-16 pt-2 sm:px-6 [&>*]:min-w-0">{children}</main>
      </div>
    </div>
  )
}

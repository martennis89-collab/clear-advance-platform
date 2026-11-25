'use client'

import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { saveView } from '@/app/marketing/shell-actions'

/** The sidebar's links, with the current area marked. On a phone the groups become one scrolling row. */
export function NavLinks({ nav }: { nav: { group: string; items: [string, string][] }[] }) {
  const path = usePathname()
  const active = (href: string) => (href === '/marketing' ? path === href : path === href || path.startsWith(`${href}/`))
  return (
    <nav aria-label="Marketing OS" className="flex gap-1 overflow-x-auto px-3 pb-3 lg:block lg:overflow-visible">
      {nav.map((g) => (
        <div key={g.group} className="flex shrink-0 gap-1 lg:mb-3 lg:block">
          <p className="hidden px-1 pb-1 text-[11px] font-medium uppercase tracking-wide text-[var(--color-muted)] lg:block">{g.group}</p>
          {g.items.map(([href, label]) => (
            <Link
              key={href}
              href={href}
              aria-current={active(href) ? 'page' : undefined}
              className={`block whitespace-nowrap rounded px-2 py-1 text-sm ${active(href) ? 'bg-[var(--color-page)] font-medium text-[var(--color-ink)]' : 'text-[var(--color-muted)] hover:bg-[var(--color-page)] hover:text-[var(--color-ink)]'}`}
            >
              {label}
            </Link>
          ))}
        </div>
      ))}
    </nav>
  )
}

/** Keep the page as it is filtered right now under a name. */
export function SaveViewButton() {
  const path = usePathname()
  const query = useSearchParams().toString()
  if (!query) return null
  return (
    <form action={saveView} className="flex items-center gap-1">
      <input type="hidden" name="href" value={`${path}?${query}`} />
      <label className="sr-only" htmlFor="save-view-name">Name for this view</label>
      <input id="save-view-name" name="name" required maxLength={60} placeholder="Name this view" className="w-36 rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2 py-1 text-xs" />
      <button type="submit" className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2 py-1 text-xs hover:border-[var(--color-ink)]">Save view</button>
    </form>
  )
}

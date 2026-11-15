import Link from 'next/link'
import type { PageWindow } from '@/lib/pagination'

const COPY = {
  bg: { previous: '← По-нови', next: 'По-стари →', of: 'от', page: 'Страница' },
  en: { previous: '← Newer', next: 'Older →', of: 'of', page: 'Page' },
} as const

/** Newer / older links for a list ordered newest first. */
export function Pager({
  window,
  basePath,
  locale = 'en',
}: {
  window: PageWindow
  basePath: string
  locale?: 'bg' | 'en'
}) {
  if (window.pageCount <= 1) return null
  const copy = COPY[locale]
  const href = (page: number) => (page === 1 ? basePath : `${basePath}?page=${page}`)
  const first = window.from + 1
  const last = Math.min(window.to + 1, window.total)

  return (
    <nav className="flex flex-wrap items-center justify-between gap-3 text-sm" aria-label={copy.page}>
      <span className="text-[var(--color-muted)] tabular-nums">
        {first}–{last} {copy.of} {window.total}
      </span>
      <span className="flex gap-3">
        {window.page > 1 ? (
          <Link href={href(window.page - 1)} className="underline underline-offset-4">
            {copy.previous}
          </Link>
        ) : null}
        {window.page < window.pageCount ? (
          <Link href={href(window.page + 1)} className="underline underline-offset-4">
            {copy.next}
          </Link>
        ) : null}
      </span>
    </nav>
  )
}

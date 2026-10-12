import Link from 'next/link'
import { signOut } from '@/app/login/actions'

/** Shared chrome for both the platform console and a client dashboard. */
export function TopBar({
  title,
  subtitle,
  href,
  email,
  signOutLabel = 'Sign out',
  passwordLabel = 'Password',
}: {
  title: string
  subtitle?: string
  href: string
  email: string | null
  signOutLabel?: string
  passwordLabel?: string
}) {
  return (
    <header className="border-b border-[var(--color-line)] bg-[var(--color-panel)]">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-6 py-4">
        <div>
          <Link href={href} className="text-sm font-medium tracking-tight">
            {title}
          </Link>
          {subtitle ? (
            <p className="text-xs text-[var(--color-muted)]">{subtitle}</p>
          ) : null}
        </div>
        <div className="flex items-center gap-4">
          {email ? (
            <span className="text-xs text-[var(--color-muted)]">{email}</span>
          ) : null}
          <Link href="/account/password" className="text-xs underline underline-offset-4">
            {passwordLabel}
          </Link>
          <form action={signOut}>
            <button type="submit" className="text-xs underline underline-offset-4">
              {signOutLabel}
            </button>
          </form>
        </div>
      </div>
    </header>
  )
}

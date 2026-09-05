import { redirect } from 'next/navigation'
import { getSessionUser, landingPathFor } from '@/lib/auth'
import { signIn } from './actions'

export const dynamic = 'force-dynamic'

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>
}) {
  const session = await getSessionUser()
  if (session) redirect(await landingPathFor(session))

  const { error, next } = await searchParams

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 px-6">
      <div>
        <h1 className="text-lg font-medium tracking-tight">Clear Advance</h1>
        <p className="mt-1 text-sm text-[var(--color-muted)]">Sign in to continue.</p>
      </div>

      <form action={signIn} className="flex flex-col gap-3">
        {next ? <input type="hidden" name="next" value={next} /> : null}

        <label className="flex flex-col gap-1 text-sm">
          Email
          <input
            name="email"
            type="email"
            autoComplete="email"
            required
            className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          Password
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            required
            className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2"
          />
        </label>

        {error ? (
          <p className="text-sm text-red-700">Incorrect email or password.</p>
        ) : null}

        <button
          type="submit"
          className="mt-1 rounded bg-[var(--color-accent)] px-3 py-2 text-sm font-medium text-white"
        >
          Sign in
        </button>
      </form>

      <p className="text-xs text-[var(--color-muted)]">
        Accounts are created by Clear Advance. There is no self-service signup.
      </p>
    </main>
  )
}

import { signOut } from '@/app/login/actions'

/**
 * A real user with no organisation and no platform-admin flag. Reachable only
 * if someone was created but never granted membership.
 */
export default function NoAccessPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-6">
      <h1 className="text-xl font-medium">No access yet</h1>
      <p className="text-sm text-[var(--color-muted)]">
        This account is not a member of any organisation. Ask Clear Advance to add you.
      </p>
      <form action={signOut}>
        <button type="submit" className="text-sm underline underline-offset-4">
          Sign out
        </button>
      </form>
    </main>
  )
}

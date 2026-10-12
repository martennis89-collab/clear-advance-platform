'use client'

import { useActionState, useState } from 'react'
import {
  createClientLogin,
  type CreateClientLoginState,
} from '@/app/admin/clients/actions'

const INPUT =
  'w-full rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2.5 text-sm outline-none transition-colors focus:border-[var(--color-accent)] focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-accent)_18%,transparent)]'

export function ClientLoginCreator({ orgSlug }: { orgSlug: string }) {
  const [state, action, pending] = useActionState<CreateClientLoginState | null, FormData>(
    createClientLogin,
    null,
  )
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  if (state?.email && state.password) {
    const { email, password } = state

    async function copyCredentials() {
      try {
        const credentials = `Clear Advance\n${window.location.origin}/login\nEmail: ${email}\nPassword: ${password}\n\nПри първия вход ще те помолим да избереш своя парола.\nYou will be asked to choose your own password when you first sign in.`
        await navigator.clipboard.writeText(credentials)
        setCopyState('copied')
        window.setTimeout(() => setCopyState('idle'), 2000)
      } catch {
        setCopyState('failed')
      }
    }

    return (
      <div className="mt-4 rounded border border-emerald-200 bg-emerald-50 p-4 text-emerald-950">
        <p className="text-sm font-medium">Client login created</p>
        <p className="mt-1 text-xs text-emerald-900">
          Shown once. Share these details privately; Clear Advance does not retain the password.
          This is a temporary password: the client is asked to choose their own at first sign-in.
        </p>
        <dl className="mt-3 grid gap-1 text-sm">
          <div className="grid grid-cols-[5rem_1fr] gap-2">
            <dt className="text-emerald-800">Email</dt>
            <dd className="break-all font-mono">{email}</dd>
          </div>
          <div className="grid grid-cols-[5rem_1fr] gap-2">
            <dt className="text-emerald-800">Password</dt>
            <dd className="break-all font-mono">{password}</dd>
          </div>
        </dl>
        <button
          type="button"
          onClick={copyCredentials}
          className="mt-4 rounded bg-[var(--color-accent)] px-3 py-2 text-sm font-medium text-white focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] focus:ring-offset-2"
        >
          {copyState === 'copied' ? 'Copied' : 'Copy login details'}
        </button>
        <p className="mt-2 text-xs text-emerald-900" aria-live="polite">
          {copyState === 'copied'
            ? 'Login details copied.'
            : copyState === 'failed'
              ? 'Copy was blocked. Select and copy the details above.'
              : ''}
        </p>
      </div>
    )
  }

  return (
    <form action={action} className="mt-4">
      <input type="hidden" name="org" value={orgSlug} />
      <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2 disabled:opacity-60">
        <legend className="sr-only">Create client login</legend>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Client contact name
          <input name="full_name" required autoComplete="name" className={INPUT} />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Client email
          <input name="email" type="email" required autoComplete="email" className={INPUT} />
        </label>
      </fieldset>

      {state?.error ? <p role="alert" className="mt-3 text-sm text-red-700">{state.error}</p> : null}

      <button
        type="submit"
        disabled={pending}
        className="mt-3 rounded bg-[var(--color-accent)] px-3 py-2 text-sm font-medium text-white disabled:cursor-wait disabled:opacity-50"
      >
        {pending ? 'Creating login…' : 'Create client login'}
      </button>
    </form>
  )
}

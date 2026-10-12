'use client'

import { useActionState } from 'react'
import { changePassword, type ChangePasswordState } from '@/app/account/password/actions'

const INPUT =
  'w-full rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2.5 text-sm outline-none transition-colors focus:border-[var(--color-accent)] focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-accent)_18%,transparent)]'

export interface ChangePasswordCopy {
  current: string
  next: string
  confirm: string
  hint: string
  submit: string
  pending: string
  errors: Record<NonNullable<ChangePasswordState['error']>, string>
}

export function ChangePasswordForm({ copy }: { copy: ChangePasswordCopy }) {
  const [state, action, pending] = useActionState<ChangePasswordState | null, FormData>(
    changePassword,
    null,
  )

  return (
    <form action={action} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm">
        {copy.current}
        <input
          name="current"
          type="password"
          autoComplete="current-password"
          required
          className={INPUT}
        />
      </label>

      <label className="flex flex-col gap-1 text-sm">
        {copy.next}
        <input
          name="next"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          className={INPUT}
        />
        <span className="text-xs text-[var(--color-muted)]">{copy.hint}</span>
      </label>

      <label className="flex flex-col gap-1 text-sm">
        {copy.confirm}
        <input
          name="confirm"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          className={INPUT}
        />
      </label>

      {state?.error ? (
        <p role="alert" className="text-sm text-red-700">
          {copy.errors[state.error]}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={pending}
        className="mt-1 rounded bg-[var(--color-accent)] px-3 py-2 text-sm font-medium text-white disabled:opacity-60"
      >
        {pending ? copy.pending : copy.submit}
      </button>
    </form>
  )
}

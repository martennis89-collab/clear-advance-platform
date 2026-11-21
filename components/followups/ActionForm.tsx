'use client'

import { useActionState, type ReactNode } from 'react'
import type { FollowupFormState } from '@/app/o/[org]/follow-ups/actions'

/**
 * A form around one follow-up Server Action that shows the answer in place.
 *
 * The follow-up actions refuse things for reasons a receptionist can act on
 * ("someone else changed this lead", "choose a reason"). Thrown, those would be
 * an error page; returned through useActionState they are a line under the
 * button that was pressed.
 */
export function ActionForm({
  action,
  hidden,
  children,
  className,
}: {
  action: (previous: FollowupFormState | null, form: FormData) => Promise<FollowupFormState>
  /** Hidden fields: the organisation, the lead, the version of the screen. */
  hidden: Record<string, string | number>
  children: ReactNode
  className?: string
}) {
  const [state, formAction, pending] = useActionState<FollowupFormState | null, FormData>(action, null)
  return (
    <form action={formAction} className={className} aria-busy={pending}>
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={String(value)} />
      ))}
      <fieldset disabled={pending} className="contents">
        {children}
      </fieldset>
      {state?.error ? (
        <p role="alert" className="mt-2 w-full basis-full text-xs text-red-700">
          {state.error}
        </p>
      ) : null}
      {state?.ok ? (
        <p role="status" className="mt-2 w-full basis-full text-xs text-emerald-800">
          {state.ok}
        </p>
      ) : null}
    </form>
  )
}

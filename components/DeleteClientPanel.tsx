'use client'

import { useActionState } from 'react'
import { deleteClient } from '@/app/admin/clients/actions'

/**
 * The one way to remove a client entirely.
 *
 * Tucked inside a <details> on purpose: this sits at the bottom of a page people
 * open daily to look at leads, and a destructive control that is always on show
 * is one that eventually gets clicked by someone looking for something else.
 *
 * It says what is lost and, just as importantly, what is not: conversions Meta
 * has already accepted stay with Meta, and anything still sending to this client
 * will start failing. Those are the surprises that arrive a week later.
 */
export function DeleteClientPanel({
  orgSlug,
  orgName,
  leads,
  orders,
  ecommerce,
  managedByPartner,
}: {
  orgSlug: string
  orgName: string
  leads: number
  orders: number
  ecommerce: boolean
  managedByPartner: boolean
}) {
  const [state, action, pending] = useActionState(deleteClient, null)

  return (
    <details className="rounded border border-red-200 bg-[var(--color-panel)] p-5">
      <summary className="cursor-pointer text-sm font-medium text-red-700">
        Delete this client
      </summary>

      <div className="mt-3 space-y-3 text-sm text-[var(--color-muted)]">
        <p>
          Permanently deletes <strong className="text-[var(--color-ink)]">{orgName}</strong>{' '}
          and everything it owns: {leads} lead{leads === 1 ? '' : 's'}
          {ecommerce ? `, ${orders} order${orders === 1 ? '' : 's'}` : ''}, with their
          appointments, sales, conversion events and delivery records; the advertising
          destination; its API keys; and any login that exists only for this client.
          It cannot be undone.
        </p>

        <div>
          <p className="font-medium text-[var(--color-ink)]">What this does not undo</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>
              Conversions Meta has already accepted stay with Meta. Removing those is a
              separate request to Meta.
            </li>
            <li>
              Anything still sending to this client — a landing page
              {ecommerce ? ', or the Stripe webhook for its shop' : ''} — will start
              failing straight away. Take the key out of it first.
            </li>
            {managedByPartner ? (
              <li>
                This client was created by a partner (Zubite). The partner keeps its own
                copy of the key and will keep trying to report leads to a client that no
                longer exists. Disconnect it on the partner&apos;s side as well.
              </li>
            ) : null}
          </ul>
        </div>

        <form action={action} className="flex items-end gap-2">
          <input type="hidden" name="org" value={orgSlug} />
          <label className="flex flex-1 flex-col gap-1">
            Type <code>{orgSlug}</code> to confirm
            <input
              name="confirm"
              autoComplete="off"
              className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2"
            />
          </label>
          <button
            type="submit"
            disabled={pending}
            className="rounded bg-red-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {pending ? 'Deleting…' : 'Delete client permanently'}
          </button>
        </form>

        {state?.error ? <p className="text-red-700">{state.error}</p> : null}
      </div>
    </details>
  )
}

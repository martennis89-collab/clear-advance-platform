'use client'

import { useActionState } from 'react'
import { purgeTestData } from '@/app/admin/clients/actions'

export function TestDataPanel({
  orgSlug,
  testLeads,
  testOrders,
}: {
  orgSlug: string
  testLeads: number
  testOrders: number
}) {
  const [state, action, pending] = useActionState(purgeTestData, null)
  const total = testLeads + testOrders

  return (
    <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
      <h2 className="text-sm font-medium">Test data</h2>

      {total === 0 ? (
        <p className="mt-1 text-sm text-[var(--color-muted)]">
          Nothing recorded as test. Leads are marked when they arrive, from the
          destination&apos;s test mode, so a real patient never becomes deletable later.
        </p>
      ) : (
        <>
          <p className="mt-1 text-sm text-[var(--color-muted)]">
            {testLeads} test lead{testLeads === 1 ? '' : 's'} and {testOrders} test
            order{testOrders === 1 ? '' : 's'}. Deleting removes them and everything
            derived from them — appointments, sales, conversion events and delivery
            records. It cannot be undone, and it cannot reach a real lead or a live
            payment.
          </p>

          <form action={action} className="mt-3 flex items-end gap-2">
            <input type="hidden" name="org" value={orgSlug} />
            <label className="flex flex-1 flex-col gap-1 text-sm">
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
              {pending ? 'Deleting…' : 'Delete test data'}
            </button>
          </form>
        </>
      )}

      {state?.error ? <p className="mt-3 text-sm text-red-700">{state.error}</p> : null}
      {state?.message ? (
        <p className="mt-3 text-sm text-emerald-700">{state.message}</p>
      ) : null}
    </div>
  )
}

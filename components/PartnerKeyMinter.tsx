'use client'

import { useActionState } from 'react'
import { mintPartnerKey } from '@/app/admin/partners/actions'

export function PartnerKeyMinter() {
  const [state, action, pending] = useActionState(mintPartnerKey, null)

  return (
    <div className="mt-4">
      <form action={action} className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm">
          Partner id
          <input
            name="slug"
            defaultValue="zubite"
            className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2"
          />
        </label>
        <label className="flex flex-1 flex-col gap-1 text-sm">
          Partner name
          <input
            name="name"
            defaultValue="Zubite.bg"
            className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2"
          />
        </label>
        <button
          type="submit"
          disabled={pending}
          className="rounded bg-[var(--color-accent)] px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {pending ? 'Minting…' : 'Mint partner key'}
        </button>
      </form>

      <p className="mt-2 text-xs text-[var(--color-muted)]">
        Minting revokes this partner&apos;s previous key. Until the partner has the new one,
        it stops enrolling clinics.
      </p>

      {state?.error ? <p className="mt-3 text-sm text-red-700">{state.error}</p> : null}

      {state?.key ? (
        <div className="mt-3 rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-3">
          <p className="text-xs text-[var(--color-muted)]">
            Shown once. Only a hash is stored, so this cannot be recovered. In Render, open the
            <code> zubite-api </code> service, go to Environment, set
            <code> CLEAR_ADVANCE_PARTNER_KEY </code> to this value, and save.
            {state.revoked ? ` ${state.revoked} previous key${state.revoked === 1 ? ' was' : 's were'} revoked.` : ''}
          </p>
          <code className="mt-2 block break-all text-sm">{state.key}</code>
        </div>
      ) : null}
    </div>
  )
}

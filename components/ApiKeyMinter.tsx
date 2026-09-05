'use client'

import { useActionState } from 'react'
import { mintApiKey } from '@/app/admin/clients/actions'

export function ApiKeyMinter({ orgSlug }: { orgSlug: string }) {
  const [state, action, pending] = useActionState(mintApiKey, null)

  return (
    <div className="mt-4">
      <form action={action} className="flex items-end gap-2">
        <input type="hidden" name="org" value={orgSlug} />
        <label className="flex flex-1 flex-col gap-1 text-sm">
          Key name
          <input
            name="name"
            defaultValue="Landing page"
            className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2"
          />
        </label>
        <button
          type="submit"
          disabled={pending}
          className="rounded bg-[var(--color-accent)] px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {pending ? 'Minting…' : 'Mint key'}
        </button>
      </form>

      {state?.error ? <p className="mt-3 text-sm text-red-700">{state.error}</p> : null}

      {state?.key ? (
        <div className="mt-3 rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-3">
          <p className="text-xs text-[var(--color-muted)]">
            Shown once. Only a hash is stored, so this cannot be recovered — copy it into
            the landing page&apos;s <code>CLEAR_ADVANCE_API_KEY</code> now.
          </p>
          <code className="mt-2 block break-all text-sm">{state.key}</code>
        </div>
      ) : null}
    </div>
  )
}

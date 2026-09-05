'use client'

import { useActionState, useState } from 'react'
import Link from 'next/link'
import {
  createMetaClient,
  type CreateMetaClientState,
} from '@/app/admin/clients/actions'

const INPUT =
  'w-full rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2.5 text-sm outline-none transition-colors focus:border-[var(--color-accent)] focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-accent)_18%,transparent)]'

const initialState: CreateMetaClientState | null = null

export function ClientOnboardingForm() {
  const [state, action, pending] = useActionState(createMetaClient, initialState)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  if (state?.key && state.slug) {
    const envBlock = `CLEAR_ADVANCE_API_URL=${state.apiUrl ?? ''}\nCLEAR_ADVANCE_API_KEY=${state.key}`

    async function copyConfiguration() {
      try {
        await navigator.clipboard.writeText(envBlock)
        setCopyState('copied')
        window.setTimeout(() => setCopyState('idle'), 2000)
      } catch {
        setCopyState('failed')
      }
    }

    return (
      <div className="mt-7 rounded border border-emerald-200 bg-emerald-50 p-5 text-emerald-950">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold">{state.clientName} is connected</h2>
            <p className="mt-1 max-w-2xl text-sm text-emerald-900">
              Meta delivery is enabled in Test Events mode. Copy this configuration into
              the landing page deployment before leaving this screen.
            </p>
          </div>
          <span className="shrink-0 rounded-full bg-emerald-700 px-2.5 py-1 text-xs font-medium text-white">
            Test mode
          </span>
        </div>

        <pre className="mt-4 overflow-x-auto rounded bg-white p-3 text-xs leading-6 text-[var(--color-ink)]">
          <code>{envBlock}</code>
        </pre>
        <p className="mt-2 text-xs text-emerald-900">
          The key is shown once. The Pixel ID and encrypted CAPI token stay in Clear
          Advance and never need to be placed in the landing-page project.
        </p>

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={copyConfiguration}
            className="rounded bg-[var(--color-accent)] px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-[#0f443d] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] focus:ring-offset-2"
          >
            {copyState === 'copied' ? 'Copied' : 'Copy landing-page configuration'}
          </button>
          <Link
            href={`/admin/clients/${state.slug}`}
            className="rounded border border-emerald-300 bg-white px-3 py-2 text-sm font-medium text-emerald-950 transition-colors hover:bg-emerald-100 focus:outline-none focus:ring-2 focus:ring-emerald-700 focus:ring-offset-2"
          >
            Open client and verify events
          </Link>
        </div>
        <p className="mt-2 text-xs text-emerald-900" aria-live="polite">
          {copyState === 'copied'
            ? 'Configuration copied.'
            : copyState === 'failed'
              ? 'Copy was blocked by the browser. Select the two lines above and copy them manually.'
              : ''}
        </p>
      </div>
    )
  }

  return (
    <form action={action} className="mt-7 max-w-2xl">
      <fieldset disabled={pending} className="space-y-5 disabled:opacity-70">
        <legend className="text-sm font-semibold">Client</legend>
        <p className="mt-1 text-sm text-[var(--color-muted)]">
          The workspace owns its leads, destination, and landing-page key.
        </p>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Client name
            <input name="name" required placeholder="Dr Kamborlieva" className={INPUT} />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Workspace ID
            <input
              name="slug"
              required
              pattern="[a-z0-9][a-z0-9\-]{0,46}[a-z0-9]"
              placeholder="kamborlieva"
              className={INPUT}
            />
            <span className="text-xs font-normal text-[var(--color-muted)]">
              Lowercase letters, numbers, and hyphens.
            </span>
          </label>
        </div>

        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Landing-page domain <span className="font-normal text-[var(--color-muted)]">(optional for now)</span>
          <input name="domain" inputMode="url" placeholder="diamondclinic.bg" className={INPUT} />
        </label>

        <div className="border-t border-[var(--color-line)] pt-5">
          <h2 className="text-sm font-semibold">Meta connection</h2>
          <p className="mt-1 text-sm text-[var(--color-muted)]">
            Paste the three values from Events Manager. Clear Advance handles every
            server event after this.
          </p>
        </div>

        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Pixel ID
          <input
            name="meta_pixel_id"
            required
            inputMode="numeric"
            pattern="[0-9]{5,30}"
            placeholder="1234567890123456"
            className={INPUT}
          />
        </label>

        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Conversions API token
          <input
            name="meta_capi_token"
            required
            type="password"
            autoComplete="off"
            placeholder="Paste the complete token"
            className={INPUT}
          />
          <span className="text-xs font-normal text-[var(--color-muted)]">
            Encrypted before storage and never shown again.
          </span>
        </label>

        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Test Event Code
          <input
            name="meta_test_event_code"
            required
            autoComplete="off"
            placeholder="TEST12345"
            className={INPUT}
          />
          <span className="text-xs font-normal text-[var(--color-muted)]">
            Keeps initial events in Meta Test Events until you verify the full funnel.
          </span>
        </label>

        <details className="border-t border-[var(--color-line)] pt-4 text-sm">
          <summary className="cursor-pointer font-medium text-[var(--color-muted)] hover:text-[var(--color-ink)]">
            Regional settings
          </summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 font-medium">
              Currency
              <input name="currency" defaultValue="EUR" maxLength={3} className={INPUT} />
            </label>
            <label className="flex flex-col gap-1.5 font-medium">
              Timezone
              <input name="timezone" defaultValue="Europe/Sofia" className={INPUT} />
            </label>
          </div>
        </details>
      </fieldset>

      {state?.error ? (
        <p role="alert" className="mt-4 text-sm text-red-700">{state.error}</p>
      ) : null}

      <button
        type="submit"
        disabled={pending}
        className="mt-5 rounded bg-[var(--color-accent)] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#0f443d] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] focus:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
      >
        {pending ? 'Connecting client…' : 'Create client and connect Meta'}
      </button>
    </form>
  )
}

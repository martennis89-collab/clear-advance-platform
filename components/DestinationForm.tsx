'use client'

import { useState } from 'react'
import { saveDestination } from '@/app/admin/clients/actions'

const INPUT =
  'rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2'

export interface Destination {
  provider: string
  endpoint_url: string | null
  secret_hint: string | null
  meta_pixel_id: string | null
  meta_capi_token_hint: string | null
  meta_test_event_code: string | null
  enabled: boolean
  test_mode: boolean
}

export function DestinationForm({
  orgSlug,
  destination,
}: {
  orgSlug: string
  destination: Destination | null
}) {
  const [provider, setProvider] = useState(destination?.provider ?? 'meta_capi')
  const hasToken = Boolean(destination?.meta_capi_token_hint)
  const hasContainerSecret = Boolean(destination?.secret_hint)

  return (
    <form action={saveDestination} className="mt-4 flex flex-col gap-3">
      <input type="hidden" name="org" value={orgSlug} />

      <label className="flex flex-col gap-1 text-sm">
        Where conversions go
        <select
          name="provider"
          value={provider}
          onChange={(event) => setProvider(event.target.value)}
          className={INPUT}
        >
          <option value="meta_capi">Meta Conversions API — direct</option>
          <option value="stape">Tagging container — Meta, Google and GA4</option>
        </select>
      </label>

      {provider === 'meta_capi' ? (
        <>
          <p className="text-xs text-[var(--color-muted)]">
            Events go straight to one pixel. Nothing else is needed — no container, no
            Tag Manager, no DNS. The access token is stored encrypted and is never sent
            back to this page.
          </p>

          <label className="flex flex-col gap-1 text-sm">
            Pixel ID
            <input
              name="meta_pixel_id"
              defaultValue={destination?.meta_pixel_id ?? ''}
              placeholder="1234567890123456"
              className={INPUT}
            />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            Conversions API access token
            <input
              name="meta_capi_token"
              type="password"
              autoComplete="off"
              placeholder={hasToken ? 'Stored — leave blank to keep it' : 'EAAG…'}
              className={INPUT}
            />
            {hasToken ? (
              <span className="text-xs text-[var(--color-muted)]">
                Currently set: {destination?.meta_capi_token_hint}. Leave blank unless you
                are replacing it.
              </span>
            ) : null}
          </label>

          <label className="flex flex-col gap-1 text-sm">
            Test event code
            <input
              name="meta_test_event_code"
              defaultValue={destination?.meta_test_event_code ?? ''}
              placeholder="TEST12345"
              className={INPUT}
            />
            <span className="text-xs text-[var(--color-muted)]">
              From Events Manager → Test Events. Only used while test mode is on.
            </span>
          </label>
        </>
      ) : (
        <>
          <p className="text-xs text-[var(--color-muted)]">
            Events go to the client&apos;s own container, which fans them out to Meta,
            Google Ads and GA4. Ad credentials stay in the container, never here.
          </p>

          <label className="flex flex-col gap-1 text-sm">
            Endpoint
            <input
              name="endpoint_url"
              defaultValue={destination?.endpoint_url ?? ''}
              placeholder="https://t.diamondclinic.bg/collect"
              className={INPUT}
            />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            Shared secret
            <input
              name="secret"
              type="password"
              placeholder={hasContainerSecret ? 'Stored — leave blank to keep it' : ''}
              autoComplete="off"
              className={INPUT}
            />
            <span className="text-xs text-[var(--color-muted)]">
              {hasContainerSecret
                ? `Currently set: ${destination?.secret_hint}. Leave blank to keep it.`
                : 'Sent as a bearer token so the container can reject anything that is not us.'}
            </span>
          </label>
        </>
      )}

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="enabled" defaultChecked={destination?.enabled} />
        Enabled — send queued events
      </label>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="test_mode" defaultChecked={destination?.test_mode} />
        Test mode — prove it before real conversions move
      </label>

      <button
        type="submit"
        className="mt-1 self-start rounded bg-[var(--color-accent)] px-3 py-2 text-sm font-medium text-white"
      >
        Save destination
      </button>
    </form>
  )
}

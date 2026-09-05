import Link from 'next/link'
import { createOrganization } from '../actions'

export const dynamic = 'force-dynamic'

const INPUT =
  'rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2'

export default function NewClientPage() {
  return (
    <div className="max-w-lg">
      <Link href="/admin" className="text-sm text-[var(--color-muted)]">
        ← Clients
      </Link>

      <h1 className="mt-4 text-lg font-medium tracking-tight">New client</h1>
      <p className="mt-1 text-sm text-[var(--color-muted)]">
        Creates the organisation. Its destination and API key are set on the next screen,
        once it exists.
      </p>

      <form action={createOrganization} className="mt-6 flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Name
          <input name="name" required placeholder="Diamond Clinic" className={INPUT} />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          Slug
          <input
            name="slug"
            required
            pattern="[a-z0-9][a-z0-9\-]{0,46}[a-z0-9]"
            placeholder="kamborlieva"
            className={INPUT}
          />
          <span className="text-xs text-[var(--color-muted)]">
            Lowercase, used in URLs and by the landing page. It cannot be changed later
            without breaking the key the landing page holds.
          </span>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          Domain
          <input name="domain" placeholder="diamondclinic.bg" className={INPUT} />
          <span className="text-xs text-[var(--color-muted)]">
            The client&apos;s own registrable domain. A tagging container has to sit on
            this domain or its cookies are not first-party.
          </span>
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Currency
            <input name="currency" defaultValue="EUR" className={INPUT} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Timezone
            <input name="timezone" defaultValue="Europe/Sofia" className={INPUT} />
          </label>
        </div>

        <button
          type="submit"
          className="mt-1 rounded bg-[var(--color-accent)] px-3 py-2 text-sm font-medium text-white"
        >
          Create client
        </button>
      </form>
    </div>
  )
}

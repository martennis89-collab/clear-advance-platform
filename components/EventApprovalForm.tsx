import { saveEventApproval } from '@/app/admin/clients/actions'
import { APPROVABLE_EVENTS } from '@/lib/delivery/event-policy'

const LABELS: Record<(typeof APPROVABLE_EVENTS)[number], { name: string; meta: string }> = {
  lead_created: { name: 'Lead created', meta: 'Lead' },
  lead_qualified: { name: 'Qualified', meta: 'QualifiedLead' },
  appointment_booked: { name: 'Booked', meta: 'Schedule' },
  appointment_attended: { name: 'Attended', meta: 'AppointmentAttended' },
  sale: { name: 'Sale (with the amount)', meta: 'Purchase' },
}

/**
 * The client's event allowlist. Server-rendered: a plain form, no client state.
 * null means the integration predates the allowlist and has not been reviewed.
 */
export function EventApprovalForm({
  orgSlug,
  approvedEvents,
  approvedAt,
  hasDestination,
}: {
  orgSlug: string
  approvedEvents: string[] | null
  approvedAt: string | null
  hasDestination: boolean
}) {
  const legacy = approvedEvents === null
  const approved = new Set(approvedEvents ?? [])

  if (!hasDestination) {
    return (
      <p className="mt-2 text-sm text-[var(--color-muted)]">
        Set a destination first. A new destination sends nothing until events are approved here.
      </p>
    )
  }

  return (
    <form action={saveEventApproval} className="mt-3 flex flex-col gap-3 text-sm">
      <input type="hidden" name="org" value={orgSlug} />

      {legacy ? (
        <p
          className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
          data-testid="event-policy-legacy"
        >
          Not reviewed. This destination was set up before approvals existed, so it still receives
          all five events, the sale amount included. Nothing changes until you save below.
        </p>
      ) : approved.size === 0 ? (
        <p className="rounded border border-[var(--color-line)] px-3 py-2 text-xs" data-testid="event-policy-none">
          Nothing is approved, so nothing is sent. Events are still recorded in the CRM.
        </p>
      ) : null}

      <fieldset className="flex flex-col gap-2">
        <legend className="text-xs text-[var(--color-muted)]">Events this client has approved to send</legend>
        {APPROVABLE_EVENTS.map((name) => (
          <label key={name} className="flex items-center gap-2">
            <input type="checkbox" name="event" value={name} defaultChecked={legacy ? false : approved.has(name)} />
            {LABELS[name].name} <span className="text-xs text-[var(--color-muted)]">({LABELS[name].meta})</span>
          </label>
        ))}
      </fieldset>

      <label className="flex items-start gap-2 text-xs text-[var(--color-muted)]">
        <input type="checkbox" name="confirm_sale_amount" className="mt-0.5" />
        <span>
          I confirm the client has approved sending sale amounts to this destination. Required to
          approve Sale; without it the amount stays in the CRM.
        </span>
      </label>

      <p className="text-xs text-[var(--color-muted)]">
        Events skipped while unapproved are not sent later. Approving only affects events from now on.
        {approvedAt ? ` Last reviewed ${approvedAt.slice(0, 10)}.` : ''}
      </p>

      <button type="submit" className="self-start rounded bg-[var(--color-ink)] px-3 py-2 text-white">
        {legacy ? 'Review and save approvals' : 'Save approvals'}
      </button>
    </form>
  )
}

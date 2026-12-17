# Meta event allowlist

Each client approves which conversion events may leave the platform for its
destination (Meta Conversions API directly, or a tagging container). Everything
internal is unchanged: the CRM, `tracking_events` and attribution keep every event.
Only external delivery is filtered.

## What exists

| Piece | Where |
|---|---|
| Column `integrations.approved_events` (+ `event_policy_approved_by/at`) | migration `0048_meta_event_allowlist.sql` |
| Decision rule | `lib/delivery/event-policy.ts` (`eventPolicy`) |
| Enforcement | `lib/delivery/dispatch.ts`, `deliverOne`, after the "enabled" check; covers lead events, sales and commerce orders |
| Console control (platform admin only) | `/admin/clients/<slug>` → "Approved events", action `saveEventApproval` |
| Delivery status for a held-back event | `skipped_event_not_approved` |
| Read-only audit SQL / manual approval template | `supabase/ops/list-meta-event-approvals.sql`, `supabase/ops/approve-meta-events.sql` |

## States

| `approved_events` | Meaning | Sends |
|---|---|---|
| `NULL` | **Legacy, unreviewed.** Every integration that existed before 0048. | All five events, sale amount included (unchanged) |
| `{}` | New integration, or reviewed with nothing approved. **Default for every new row.** | Nothing |
| `{lead_created,…}` | Reviewed. | Only the listed events |

* A new integration fails closed: the column default is `{}`, and a trigger turns an
  explicit `NULL` on INSERT into `{}`. A reviewed integration cannot be set back to `NULL`.
* If the dispatcher ever reads the column as missing (`undefined`), it sends nothing.
* Who approved and when is stamped by the database from the session user, not taken
  from the form.

## Events and what each one carries

| Internal event | Meta name | Carries |
|---|---|---|
| `lead_created` | `Lead` | hashed contact data, attribution, source host |
| `lead_qualified` | `QualifiedLead` | same |
| `appointment_booked` | `Schedule` | same |
| `appointment_attended` | `AppointmentAttended` (custom) | same |
| `sale` | `Purchase` | same **plus the sale amount and currency** |

**Sale amounts.** Meta rejects a `Purchase` with no value, so there is no useful
"sale without its amount". Approving `sale` is therefore the explicit approval to send
the amount; the console requires a separate confirmation tick for it. Not approving
`sale` keeps every amount internal. The amount is never sent in any other event.

## Current state of existing clients

The repository records no approvals, and migration 0048 deliberately approves nothing.
So after 0048 **every existing integration is legacy**: it sends exactly what it sent
before (all five events, sale amount included) and the console shows an amber
"Not reviewed" notice. Run `supabase/ops/list-meta-event-approvals.sql` to see the
list for production; nothing in the repo can name the clients for you, and no one has
yet decided which events each client approves.

The decision per client is the owner's, with the client's agreement. Points to settle
for dental clients before approving (the platform does not decide these):

1. Whether health-related event names and their timing (`Qualified`, `Booked`,
   `AppointmentAttended`) are acceptable to send to Meta under its health-and-wellness
   data rules and the client's own privacy notice and consent text.
2. Whether `sale` and its amount may be sent at all.

### Production, read on 2026-12-01 (SELECT only, nothing changed)

Five integrations exist. All are `meta_capi`, `enabled`, **not** in test mode, and all
become legacy (`NULL`, unchanged behaviour) when 0048 is applied. None is approved yet.

| Client | Events delivered so far (status `delivered`) | Skipped for no consent | Open question for the owner |
|---|---|---|---|
| `kamborlieva` (dental) | lead_created 39, appointment_booked 20, appointment_attended 5 | 5 | Are `Booked` / `AppointmentAttended` acceptable to send for a dental dataset? |
| `anton-petev` (dental) | lead_created 26, lead_qualified 13 | 9 | Is `Qualified` acceptable? |
| `snap-dental-care` (dental) | lead_created 1 | 1 | Which events, if any? |
| `iliana` (not dental) | sale 11 (sends the sale amount) | 0 | Confirm the client approves sending purchase values. |
| `clearadvance-marketing` (own B2B) | lead_created 4 | 0 | Own account; owner decides. |

No dental client has delivered a `sale` event, so no clinic sale amount has left the
platform. `iliana` has: that is the one place a sale amount is already being sent, and
it is why `sale` approval is a deliberate, confirmed act.

Nothing in this change enables or disables any of these. Approving or narrowing an
integration is a console action by a platform admin, per client, after the owner decides.

## Migration (no silent change)

1. Deploy code and run migration 0048. Result: every existing row is `NULL`, behaviour
   unchanged. Nothing is enabled or disabled. Check with the read-only SQL:
   the number of `LEGACY` rows must equal the number of integrations.
2. Per client, the owner records the approved list. A platform admin saves it in the
   console. Dated, attributable, and visible in "Last reviewed".
3. Confirm in Meta Events Manager (test events while the integration is in test mode)
   that only the approved events arrive; confirm the Tracking health panel shows no
   unexpected failures.
4. Repeat until no `LEGACY` rows remain.

Not replayed: events skipped while unapproved stay skipped (the "re-queue" trigger only
wakes `skipped_no_integration`). Approval changes what happens next. This is
intentional: replaying old conversions later, possibly beyond Meta's seven-day window,
would be a surprise.

Known limit: changing the pixel, token or container URL of a legacy row does not
reset its review state. Review the integration after any destination change.

## Recovery

* **Approved too little** (events stopped that should flow): approve them in the console;
  they flow from then on. Skipped events are not replayed.
* **Return a client to the previous behaviour**: approve all five. (`NULL` cannot be
  restored on a reviewed row, by design.)
* **Roll back the migration** (only if the code is also rolled back first, otherwise
  `deliverOne` selects a column that no longer exists):

  ```sql
  drop trigger if exists integrations_guard_event_policy on public.integrations;
  drop function if exists app.guard_event_policy();
  alter table public.integrations
    drop constraint if exists integrations_approved_events_known,
    drop column if exists approved_events,
    drop column if exists event_policy_approved_by,
    drop column if exists event_policy_approved_at;
  -- the enum value delivery_status 'skipped_event_not_approved' cannot be dropped; it is harmless.
  ```

  Rows already marked `skipped_event_not_approved` stay marked; they would not send.

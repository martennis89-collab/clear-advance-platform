-- A recorded sale is a fact: it is corrected by voiding, never by editing or
-- deleting.
--
-- Until now any clinic operator could update or delete a sale row directly
-- (0006's policies, 0015's grants), with no record of what changed, while the
-- Purchase event derived from it stayed in the stream. A typo in an amount had
-- no auditable way out, and revenue could change without trace.
--
-- Now:
--   - amount, currency, date, lead and source of a sale can never change;
--   - a wrong sale is voided once, with a reason, by whom and when, and stays
--     visible; the corrected sale is recorded as a new row;
--   - revenue counts only sales that are not voided;
--   - a voided sale's Purchase is not sent if it has not been sent yet (see
--     lib/delivery/dispatch.ts). One already accepted by Meta stays with Meta;
--     the console says so when voiding.
--
-- Deleting is left to the erasure path (security definer functions and the
-- lead cascade), which this does not touch.
--
-- Idempotent recording needs no new index: the console now stores a one-time
-- form key as source_system 'console' + source_event_id, and the existing
-- unique sales_source_event_key (0026) turns a double click or a resubmitted
-- form into one row and therefore one Purchase.

alter table public.sales
  add column if not exists voided_at timestamptz,
  add column if not exists voided_by uuid references auth.users (id) on delete set null,
  add column if not exists void_reason text
    check (void_reason is null or char_length(btrim(void_reason)) between 3 and 500);

alter table public.sales
  drop constraint if exists sales_void_reason_pair;
alter table public.sales
  add constraint sales_void_reason_pair check ((voided_at is null) = (void_reason is null));

create or replace function app.guard_sale_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.organization_id is distinct from old.organization_id
     or new.lead_id is distinct from old.lead_id
     or new.amount_minor is distinct from old.amount_minor
     or new.currency is distinct from old.currency
     or new.occurred_at is distinct from old.occurred_at
     or new.source_system is distinct from old.source_system
     or new.source_event_id is distinct from old.source_event_id
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'a recorded sale cannot be edited; void it and record the correct sale';
  end if;

  if old.voided_at is not null then
    raise exception 'this sale is already voided';
  end if;

  if new.voided_at is null and new.void_reason is null and new.note is not distinct from old.note then
    return new;
  end if;

  if new.note is distinct from old.note then
    raise exception 'a recorded sale cannot be edited; void it and record the correct sale';
  end if;

  -- The only change allowed: voiding, once. Who and when are set here, not by
  -- the caller.
  new.voided_at := now();
  new.voided_by := auth.uid();
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists sales_guard_update on public.sales;
create trigger sales_guard_update
  before update on public.sales
  for each row execute function app.guard_sale_update();

drop policy if exists "sales deletable by org operators and platform admins" on public.sales;
revoke delete on table public.sales from authenticated;

comment on column public.sales.voided_at is
  'Set once when an operator voids a mistaken sale. Voided sales stay visible and are excluded from revenue; their unsent Purchase is not delivered.';
comment on column public.sales.void_reason is
  'Why the sale was voided ("amount mistyped: 400 not 4000"). Required with voided_at.';

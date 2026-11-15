-- Deleting a user must not be blocked by the sale immutability guard (0033).
--
-- sales.created_by and sales.voided_by reference auth.users ON DELETE SET NULL.
-- That action is an UPDATE of the sales row, which fired the guard and raised
-- "a recorded sale cannot be edited" (or "already voided" for a voided sale), so
-- removing any user who had ever recorded or voided a sale failed. Erasing a
-- user is a legitimate operation and must not need the sales rewritten by hand.
--
-- The exemption is as narrow as the cause: it applies only inside the foreign
-- key's own trigger (pg_trigger_depth() > 1, never true for a direct statement
-- from a clinic or admin session) and only when the sole change is created_by
-- or voided_by becoming null (the foreign key clears one column per action). The amount, currency, lead, dates and the
-- void itself stay exactly as they were.

create or replace function app.guard_sale_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if pg_trigger_depth() > 1
     and (new.created_by is null or new.created_by is not distinct from old.created_by)
     and (new.voided_by is null or new.voided_by is not distinct from old.voided_by)
     and (new.created_by is distinct from old.created_by or new.voided_by is distinct from old.voided_by)
     and (to_jsonb(new) - 'created_by' - 'voided_by' - 'updated_at')
         is not distinct from (to_jsonb(old) - 'created_by' - 'voided_by' - 'updated_at') then
    return new;
  end if;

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

  new.voided_at := now();
  new.voided_by := auth.uid();
  new.updated_at := now();
  return new;
end;
$$;

-- The deduplication key must be the merchant's own order identifier.
--
-- It was `commerce_<our uuid>`, which is meaningful only inside this database.
-- A shop that already reports Purchase itself keys on its order id, so the two
-- events carry different ids, Meta cannot tell they are the same sale, and the
-- revenue is counted twice. That is worse than not sending at all: it teaches
-- the bidding algorithm that a customer is worth double.
--
-- Keying on the order id makes the two collapse into one conversion, which also
-- means a shop can be migrated onto this platform without a flag day: both may
-- send during the overlap and Meta will still count one sale.

create or replace function app.emit_commerce_purchase() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.quarantine_reason is null then
    insert into tracking_events(organization_id, commerce_order_id, event_name, occurred_at, value_minor, currency, event_id, source_id)
      values(new.organization_id, new.id, 'sale', new.occurred_at, new.amount_minor, new.currency, new.provider_order_id, new.id);
  end if;
  return new;
end $$;

-- A shop may report its own orders, not only forward Stripe webhooks.
--
-- Stripe carries card payments. A Bulgarian bookshop also takes cash on
-- delivery and bank transfer, and those are the same commercial fact. Ingesting
-- only the card subset would teach Meta that one payment method converts and
-- the others do not - a systematically wrong bid signal, and worse than sending
-- nothing at all.

alter table public.commerce_connections drop constraint if exists commerce_connections_provider_check;
alter table public.commerce_connections add constraint commerce_connections_provider_check
  check (provider in ('stripe', 'direct'));

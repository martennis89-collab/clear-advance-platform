-- Meta's own cookies are not hashes, and must not be treated as though they were.
--
-- match_data required every value to be a 64-character hash. That was right for
-- the Stripe path, which only ever contributes hashed personal fields. It is
-- wrong for a shop reporting its own orders: `fbp` and `fbc` are the cookies
-- that carry the link back to the ad click, Meta matches them literally, and
-- hashing them destroys the only reliable attribution a purchase has.
--
-- The effect was that any order from someone who had actually clicked an ad was
-- rejected outright -- exactly the orders worth reporting, and silently, because
-- the endpoint answered 503 and the shop logged a failure nobody was reading.
--
-- They are allowed by name AND by shape. Whitelisting the keys alone would let
-- an email be smuggled through as "fbp" and stored in the clear, which is the
-- one thing this check exists to prevent.

create or replace function app.prepare_commerce_order() returns trigger language plpgsql security definer set search_path = public as $$
declare c record;
begin
  select * into c from commerce_connections
   where id = new.connection_id and organization_id = new.organization_id;
  if not found or not c.enabled or c.livemode <> new.livemode then
    raise exception 'inactive or mismatched connection';
  end if;
  if not exists (
    select 1 from organizations o
     join integrations i on i.organization_id = o.id and i.id = c.integration_id
     where o.id = new.organization_id and o.client_type = 'ecommerce' and i.provider = 'meta_capi'
  ) then
    raise exception 'commerce requires an ecommerce tenant and its Meta destination';
  end if;
  new.source_url := c.source_url;
  new.consent_marketing := new.consent_marketing and c.consent_notice_verified;
  if not new.consent_marketing then new.match_data := '{}'; end if;
  if exists (
    select 1 from jsonb_each_text(new.match_data) p
     where case
       when p.key in ('fbp', 'fbc')
         then p.value !~ '^fb\.[0-9]+\.[0-9]+\.[A-Za-z0-9_.-]{1,200}$'
       when p.key in ('em','ph','fn','ln','ct','st','zp','country','external_id')
         then p.value !~ '^[a-f0-9]{64}$'
       else true
     end
  ) then
    raise exception 'match data must contain only normalized hashes, or fbp/fbc in Meta cookie format';
  end if;
  new.quarantine_reason := case when new.occurred_at > now() then 'future_event'
    when new.occurred_at <= now() - interval '7 days' then 'expired_event'
    when new.consent_marketing and new.match_data = '{}' then 'missing_match_data' else null end;
  return new;
end $$;

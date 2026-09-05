-- 0005_click_identity.sql — preserve consented advertising identity at capture.
--
-- These values exist only in the visitor's browser. Storing them on the lead
-- allows a later qualified/booked/attended event to be matched without adding
-- any event-engine or ad-platform delivery code before V0.5/V0.6.
--
-- Raw client IP and user agent are deliberately not stored. They remain a
-- separate necessity-and-retention decision rather than being collected by
-- default.

alter table public.leads
  add column fbp    text,
  add column fbc    text,
  add column wbraid text,
  add column gbraid text;

comment on column public.leads.fbp is
  'Meta browser id captured only with marketing consent.';
comment on column public.leads.fbc is
  'Meta click id captured only with marketing consent.';
comment on column public.leads.wbraid is
  'Google iOS web-to-app click id captured only with marketing consent.';
comment on column public.leads.gbraid is
  'Google iOS app-to-web click id captured only with marketing consent.';

-- ------------------------------------------------------------- retention
-- Ninety days covers Google's documented GCLID import ceiling while avoiding
-- indefinite retention. Production must schedule this function daily; the
-- maintenance script can run it manually before that scheduler exists.
create function public.purge_expired_ad_identity(
  cutoff timestamptz default (now() - interval '90 days')
)
returns bigint
language sql
security definer
set search_path = public
as $$
  with purged as (
    update public.leads
    set
      fbp = null,
      fbc = null,
      fbclid = null,
      gclid = null,
      wbraid = null,
      gbraid = null,
      first_touch = first_touch - array[
        'fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid', 'msclkid', 'fbp', 'fbc'
      ]::text[],
      last_touch = last_touch - array[
        'fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid', 'msclkid', 'fbp', 'fbc'
      ]::text[]
    where created_at < cutoff
      and (
        fbp is not null or fbc is not null or fbclid is not null or gclid is not null
        or wbraid is not null or gbraid is not null
        or first_touch ?| array[
          'fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid', 'msclkid', 'fbp', 'fbc'
        ]
        or last_touch ?| array[
          'fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid', 'msclkid', 'fbp', 'fbc'
        ]
      )
    returning 1
  )
  select count(*)::bigint from purged;
$$;

revoke execute on function public.purge_expired_ad_identity(timestamptz)
  from public, anon, authenticated;
grant execute on function public.purge_expired_ad_identity(timestamptz) to service_role;

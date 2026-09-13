-- Partner provisioning: a partner creates the organisations it manages.
--
-- Zubite is a Clear Advance customer that brings its own clinics. Every clinic
-- created on Zubite becomes an organisation here, without anyone opening the
-- console. That is the only thing this migration enables. It is not self-serve
-- signup: nobody can create an organisation without a partner key, a partner can
-- only reach organisations it created itself, and those organisations are
-- created with fixed settings and no advertising destination. Connecting a pixel
-- stays a deliberate act in the console.
--
-- Unlocked by Martin on 2026-09-13.

create table public.partners (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{0,46}[a-z0-9]$'),
  name        text not null,
  created_at  timestamptz not null default now()
);

-- Deliberately a separate table from api_keys rather than a scope column on it.
-- An ingestion key writes leads into one organisation; a partner key creates
-- organisations. Keeping them apart means no future change to how ingestion keys
-- are resolved can accidentally grant one of them the other's power.
create table public.partner_keys (
  id            uuid primary key default gen_random_uuid(),
  partner_id    uuid not null references public.partners (id) on delete cascade,
  name          text not null,
  key_prefix    text not null,
  key_hash      text not null unique,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz
);

-- No policies on either table: like api_keys, they are visible to the service
-- role and to nobody signed in.
alter table public.partners     enable row level security;
alter table public.partner_keys enable row level security;

alter table public.organizations
  add column managed_by_partner_id uuid references public.partners (id),
  add column external_ref text
    check (external_ref is null or length(external_ref) between 1 and 120);

-- A managed organisation always carries the partner's own reference for it, and
-- an unmanaged one never does. Every organisation that exists today is unmanaged.
alter table public.organizations
  add constraint organizations_partner_ref_pair
  check ((managed_by_partner_id is null) = (external_ref is null));

-- The idempotency key. The same partner sending the same reference twice gets
-- the same organisation back; two partners may use the same reference freely.
create unique index organizations_partner_external_ref
  on public.organizations (managed_by_partner_id, external_ref)
  where managed_by_partner_id is not null;

-- Which keys a partner minted, so that re-provisioning revokes those and only
-- those. A key an administrator minted by hand is never touched by a partner.
alter table public.api_keys
  add column minted_by_partner_id uuid references public.partners (id);

-- Create-or-find the organisation and issue it a fresh ingestion key, atomically.
--
-- The key is generated and hashed by the caller; only the hash arrives here, so
-- the plaintext never touches the database. Every call issues a new key and
-- revokes the previous partner-minted ones. That is what makes a lost response
-- recoverable: the partner simply calls again and receives a key that works,
-- instead of being stranded with an organisation it holds no credential for.
create function public.partner_provision_organization(
  p_partner_id   uuid,
  p_external_ref text,
  p_name         text,
  p_slug         text,
  p_key_name     text,
  p_key_prefix   text,
  p_key_hash     text
)
returns table (r_organization_id uuid, r_slug text, r_created boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org     uuid;
  v_slug    text;
  v_created boolean := false;
begin
  select o.id, o.slug into v_org, v_slug
  from public.organizations o
  where o.managed_by_partner_id = p_partner_id
    and o.external_ref = p_external_ref;

  if v_org is null then
    insert into public.organizations (
      name, slug, industry, currency, timezone, locale,
      default_phone_country, client_type, managed_by_partner_id, external_ref
    )
    values (
      p_name, p_slug, 'dental', 'EUR', 'Europe/Sofia', 'bg',
      'BG', 'lead_generation', p_partner_id, p_external_ref
    )
    on conflict (managed_by_partner_id, external_ref)
      where managed_by_partner_id is not null
      do nothing
    returning id, slug into v_org, v_slug;

    if v_org is null then
      -- Lost a race to a concurrent call for the same reference: use its row.
      select o.id, o.slug into v_org, v_slug
      from public.organizations o
      where o.managed_by_partner_id = p_partner_id
        and o.external_ref = p_external_ref;
    else
      v_created := true;
    end if;
  end if;

  update public.api_keys
  set revoked_at = now()
  where organization_id = v_org
    and minted_by_partner_id = p_partner_id
    and revoked_at is null;

  insert into public.api_keys (organization_id, name, key_prefix, key_hash, minted_by_partner_id)
  values (v_org, p_key_name, p_key_prefix, p_key_hash, p_partner_id);

  return query select v_org, v_slug, v_created;
end
$$;

revoke execute on function public.partner_provision_organization(uuid, text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.partner_provision_organization(uuid, text, text, text, text, text, text)
  to service_role;

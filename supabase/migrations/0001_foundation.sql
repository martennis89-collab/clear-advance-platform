-- 0001_foundation.sql — V0.1 multi-tenant foundation.
--
-- Organisations, users, roles, and the Row Level Security that makes tenant
-- isolation a property of the database rather than a property of our route
-- guards. If the application layer is ever wrong, these policies are what stops
-- one clinic reading another clinic's patients.

create extension if not exists pgcrypto;

-- Helper functions live in their own schema so they are not mistaken for data
-- and cannot be shadowed by anything in `public`.
create schema if not exists app;
grant usage on schema app to authenticated, anon, service_role;

-- ---------------------------------------------------------------- tenants
create table public.organizations (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{0,46}[a-z0-9]$'),
  name        text not null,
  domain      text,
  industry    text not null default 'dental',
  currency    text not null default 'EUR',
  timezone    text not null default 'Europe/Sofia',
  status      text not null default 'active'
              check (status in ('active', 'paused', 'archived')),
  created_at  timestamptz not null default now()
);

comment on table public.organizations is
  'One row per client. Every tenant-scoped table references this.';

-- ------------------------------------------------------------------ users
-- Mirrors auth.users so we can hang application data (and the platform-admin
-- flag) off a user without touching Supabase's own schema.
create table public.profiles (
  id                uuid primary key references auth.users (id) on delete cascade,
  email             text,
  full_name         text,
  is_platform_admin boolean not null default false,
  created_at        timestamptz not null default now()
);

comment on column public.profiles.is_platform_admin is
  'Clear Advance staff. Reads across all organisations. Set by SQL only.';

create function app.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, nullif(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function app.handle_new_user();

-- ----------------------------------------------------------- membership
create type public.org_role as enum ('owner', 'admin', 'member', 'viewer');

create table public.organization_members (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id         uuid not null references auth.users (id) on delete cascade,
  role            public.org_role not null default 'member',
  created_at      timestamptz not null default now(),
  unique (organization_id, user_id)
);

create index organization_members_user_idx on public.organization_members (user_id);

-- ------------------------------------------------------------- RLS helpers
-- security definer, so a policy on organization_members can ask "is this user a
-- member?" without re-entering that table's own RLS and recursing forever.
create function app.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select p.is_platform_admin from public.profiles p where p.id = auth.uid()),
    false
  );
$$;

create function app.is_org_member(org uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.organization_members m
    where m.organization_id = org
      and m.user_id = auth.uid()
  );
$$;

grant execute on function app.is_platform_admin() to authenticated;
grant execute on function app.is_org_member(uuid) to authenticated;

-- -------------------------------------------------------------------- RLS
alter table public.organizations        enable row level security;
alter table public.profiles             enable row level security;
alter table public.organization_members enable row level security;

-- Note what is absent: no insert, update or delete policies anywhere. Writes to
-- these tables happen through the service role (scripts/, ingestion) only.

create policy "organizations readable by members and platform admins"
  on public.organizations for select to authenticated
  using (app.is_org_member(id) or app.is_platform_admin());

create policy "profiles readable by self and platform admins"
  on public.profiles for select to authenticated
  using (id = auth.uid() or app.is_platform_admin());

create policy "members readable within own organisations"
  on public.organization_members for select to authenticated
  using (
    user_id = auth.uid()
    or app.is_org_member(organization_id)
    or app.is_platform_admin()
  );

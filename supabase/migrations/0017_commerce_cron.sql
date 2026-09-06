create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create extension if not exists supabase_vault with schema vault;

-- Secrets are provisioned per environment in Vault, never embedded in cron SQL.
create function app.dispatch_from_cron() returns bigint
language plpgsql security definer set search_path = public as $$
declare endpoint text; token text; request_id bigint;
begin
  select decrypted_secret into endpoint from vault.decrypted_secrets where name = 'clear_advance_dispatch_url';
  select decrypted_secret into token from vault.decrypted_secrets where name = 'clear_advance_dispatch_secret';
  if endpoint is null or token is null then return null; end if;
  if endpoint !~ '^https://' and endpoint !~ '^http://host.docker.internal:' then raise exception 'invalid dispatch URL'; end if;
  select net.http_post(url := endpoint, headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || token),
    body := '{}'::jsonb, timeout_milliseconds := 60000) into request_id;
  return request_id;
end $$;
revoke all on function app.dispatch_from_cron() from public, anon, authenticated, service_role;
select cron.schedule('clear-advance-delivery', '* * * * *', 'select app.dispatch_from_cron()');

create function public.commerce_retry_health() returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not app.is_platform_admin() then raise exception 'forbidden'; end if;
  return exists(select 1 from cron.job where jobname = 'clear-advance-delivery' and active)
    and exists(select 1 from vault.secrets where name = 'clear_advance_dispatch_url')
    and exists(select 1 from vault.secrets where name = 'clear_advance_dispatch_secret');
end $$;
revoke all on function public.commerce_retry_health() from public, anon;
grant execute on function public.commerce_retry_health() to authenticated;

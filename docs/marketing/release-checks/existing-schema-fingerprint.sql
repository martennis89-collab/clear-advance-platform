-- Read-only. One hash over everything that is NOT the Marketing OS. Run before and after
-- applying 0038-0039: both results must be identical. See README.md beside this file.
select md5(string_agg(cat||'#'||x, '|' order by cat, x)) as fp, count(*) as items from (
  select 'col' cat, c.table_name||'.'||c.column_name||':'||c.data_type||':'||c.is_nullable||':'||coalesce(c.column_default,'') x from information_schema.columns c where c.table_schema='public' and c.table_name not like 'mkt\_%'
  union all select 'con', rel.relname||':'||con.conname||':'||pg_get_constraintdef(con.oid) from pg_constraint con join pg_class rel on rel.oid=con.conrelid join pg_namespace n on n.oid=rel.relnamespace where n.nspname='public' and rel.relname not like 'mkt\_%'
  union all select 'idx', tablename||':'||indexdef from pg_indexes where schemaname='public' and tablename not like 'mkt\_%'
  union all select 'pol', tablename||':'||policyname||':'||cmd||':'||array_to_string(roles,',')||':'||coalesce(qual,'')||':'||coalesce(with_check,'') from pg_policies where schemaname in ('public','storage') and tablename not like 'mkt\_%' and policyname not like 'mkt\_%' and policyname not like 'marketing assets%'
  union all select 'rls', c.relname||':'||c.relrowsecurity::text from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relname not like 'mkt\_%'
  union all select 'fn', n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||'):'||p.prosecdef::text||':'||md5(p.prosrc)||':'||coalesce(p.proacl::text,'') from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','app') and p.proname not like 'mkt\_%' and p.proname <> 'marketing_run_from_cron' and not (n.nspname='app' and p.proname in ('is_mkt_staff'))
  union all select 'trg', c.relname||':'||t.tgname||':'||pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not t.tgisinternal and c.relname not like 'mkt\_%'
  union all select 'grant', table_name||':'||grantee||':'||privilege_type from information_schema.role_table_grants where table_schema='public' and table_name not like 'mkt\_%'
  union all select 'cron', jobname||':'||schedule||':'||command from cron.job where jobname <> 'clear-advance-marketing'
  union all select 'rows', 'organizations:'||count(*) from organizations
) t;

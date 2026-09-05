-- Meta's Test Events tab matches on a code issued per pixel. Without one there
-- is no way to prove a new client's events arrive before real conversions start
-- moving -- which is exactly when you want to be sure.
alter table public.integrations
  add column if not exists meta_test_event_code text;

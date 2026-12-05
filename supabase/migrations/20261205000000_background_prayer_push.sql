create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net;

create table if not exists public.prayer_push_vapid_keys (
  id integer primary key check (id = 1),
  public_key text not null,
  private_key text not null,
  cron_secret text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.prayer_push_subscriptions (
  endpoint text primary key,
  subscription jsonb not null,
  adhan boolean not null default true,
  later boolean not null default true,
  updated_at timestamptz not null default now(),
  constraint prayer_push_subscription_endpoint_https check (endpoint like 'https://%')
);

create table if not exists public.prayer_push_deliveries (
  endpoint text not null references public.prayer_push_subscriptions(endpoint) on delete cascade,
  event_id text not null,
  sent_at timestamptz not null default now(),
  primary key (endpoint, event_id)
);

alter table public.prayer_push_vapid_keys enable row level security;
alter table public.prayer_push_subscriptions enable row level security;
alter table public.prayer_push_deliveries enable row level security;

revoke all on public.prayer_push_vapid_keys from anon, authenticated, public;
revoke all on public.prayer_push_subscriptions from anon, authenticated, public;
revoke all on public.prayer_push_deliveries from anon, authenticated, public;
grant all on public.prayer_push_vapid_keys to service_role;
grant all on public.prayer_push_subscriptions to service_role;
grant all on public.prayer_push_deliveries to service_role;

select cron.schedule(
  'sakina-background-push',
  '* * * * *',
  $job$
  select net.http_post(
    url := 'https://lxatwysfuyurmkjkjjnq.supabase.co/functions/v1/sakina-prayer-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', 'sb_publishable_0paYrfeUM47hctGqP55QjA_R6urtfjd',
      'x-cron-secret', (select cron_secret from public.prayer_push_vapid_keys where id = 1)
    ),
    body := '{"action":"schedule"}'::jsonb,
    timeout_milliseconds := 10000
  );
  $job$
);
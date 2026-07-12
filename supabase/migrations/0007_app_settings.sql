create table public.app_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

alter table public.app_settings enable row level security;

create policy "app_settings_owner_admin_only" on public.app_settings
  for all using (public.is_owner_or_admin()) with check (public.is_owner_or_admin());

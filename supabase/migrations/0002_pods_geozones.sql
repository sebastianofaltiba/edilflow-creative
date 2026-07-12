create table public.pods (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  created_at timestamptz not null default now()
);

alter table public.pods enable row level security;

create policy "pods_select_owner_admin" on public.pods
  for select using (public.is_owner_or_admin());

create policy "pods_select_own" on public.pods
  for select using (id = public.current_pod_id());

create policy "pods_write_owner_admin" on public.pods
  for all using (public.is_owner_or_admin()) with check (public.is_owner_or_admin());

create table public.geo_zones (
  id uuid primary key default gen_random_uuid(),
  label text not null unique,
  latitude double precision not null,
  longitude double precision not null,
  radius_km double precision not null
);

alter table public.geo_zones enable row level security;

create policy "geo_zones_select_staff" on public.geo_zones
  for select using (public.current_role() in ('owner', 'admin', 'pm', 'advertiser', 'setter'));

create policy "geo_zones_write_owner_admin" on public.geo_zones
  for all using (public.is_owner_or_admin()) with check (public.is_owner_or_admin());

create table public.clients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  referente text,
  project_manager text,
  indirizzo text,
  raggio_km integer default 30,
  budget_giornaliero double precision,
  setter text,
  obiettivo_appuntamenti integer,
  orari_appuntamenti text,
  durata_appuntamenti text,
  distanza_appuntamenti text,
  zone_operative text,
  latitude double precision,
  longitude double precision,
  meta_ad_account_id text,
  meta_ad_account_name text,
  meta_campaign_prefix text,
  attivo boolean not null default true,
  geo_zone_id uuid references public.geo_zones(id),
  pod_id uuid references public.pods(id),
  created_at timestamptz not null default now()
);

create index clients_pod_id_idx on public.clients(pod_id);

alter table public.clients enable row level security;

create policy "clients_all_owner_admin" on public.clients
  for all using (public.is_owner_or_admin()) with check (public.is_owner_or_admin());

create policy "clients_select_pod" on public.clients
  for select using (
    public.current_role() in ('pm', 'advertiser', 'setter')
    and pod_id = public.current_pod_id()
  );

create policy "clients_update_pm" on public.clients
  for update using (
    public.current_role() = 'pm' and pod_id = public.current_pod_id()
  ) with check (
    public.current_role() = 'pm' and pod_id = public.current_pod_id()
  );

create policy "clients_select_own" on public.clients
  for select using (
    public.current_role() = 'cliente' and id = public.current_client_id()
  );

create table public.meta_campaign_links (
  id uuid primary key default gen_random_uuid(),
  fb_campaign_id text not null unique,
  fb_campaign_name text not null,
  client_id uuid not null references public.clients(id) on delete cascade,
  video_id uuid references public.videos(id),
  principal_fb_ad_id text,
  status text not null default 'pending',
  fb_active boolean not null default true,
  first_seen_at timestamptz not null default now(),
  decided_at timestamptz
);

create index meta_campaign_links_client_status_idx on public.meta_campaign_links(client_id, status);

create table public.meta_ad_links (
  id uuid primary key default gen_random_uuid(),
  fb_ad_id text not null unique,
  fb_ad_name text not null,
  fb_adset_id text not null,
  fb_campaign_id text not null,
  client_id uuid not null references public.clients(id) on delete cascade,
  first_seen_at timestamptz not null default now()
);

create index meta_ad_links_client_idx on public.meta_ad_links(client_id);
create index meta_ad_links_campaign_idx on public.meta_ad_links(fb_campaign_id);

create table public.kpis (
  id uuid primary key default gen_random_uuid(),
  video_id uuid references public.videos(id),
  client_id uuid references public.clients(id),
  actor_id uuid references public.actors(id),
  usp_id uuid references public.usps(id),
  impressions integer not null default 0,
  clicks integer not null default 0,
  ctr double precision not null default 0,
  spend double precision not null default 0,
  date_range text,
  created_at timestamptz not null default now()
);

alter table public.meta_campaign_links enable row level security;
alter table public.meta_ad_links enable row level security;
alter table public.kpis enable row level security;

-- meta_campaign_links: owner/admin full, advertiser full sul proprio pod,
-- pm/setter select sul proprio pod, cliente select sul proprio client
create policy "mcl_all_owner_admin" on public.meta_campaign_links
  for all using (public.is_owner_or_admin()) with check (public.is_owner_or_admin());

create policy "mcl_all_advertiser_pod" on public.meta_campaign_links
  for all using (
    public.current_role() = 'advertiser'
    and client_id in (select id from public.clients where pod_id = public.current_pod_id())
  ) with check (
    public.current_role() = 'advertiser'
    and client_id in (select id from public.clients where pod_id = public.current_pod_id())
  );

create policy "mcl_select_pod" on public.meta_campaign_links
  for select using (
    public.current_role() in ('pm', 'setter')
    and client_id in (select id from public.clients where pod_id = public.current_pod_id())
  );

create policy "mcl_select_own_client" on public.meta_campaign_links
  for select using (
    public.current_role() = 'cliente' and client_id = public.current_client_id()
  );

-- meta_ad_links: stesse regole di meta_campaign_links
create policy "mal_all_owner_admin" on public.meta_ad_links
  for all using (public.is_owner_or_admin()) with check (public.is_owner_or_admin());

create policy "mal_all_advertiser_pod" on public.meta_ad_links
  for all using (
    public.current_role() = 'advertiser'
    and client_id in (select id from public.clients where pod_id = public.current_pod_id())
  ) with check (
    public.current_role() = 'advertiser'
    and client_id in (select id from public.clients where pod_id = public.current_pod_id())
  );

create policy "mal_select_pod" on public.meta_ad_links
  for select using (
    public.current_role() in ('pm', 'setter')
    and client_id in (select id from public.clients where pod_id = public.current_pod_id())
  );

create policy "mal_select_own_client" on public.meta_ad_links
  for select using (
    public.current_role() = 'cliente' and client_id = public.current_client_id()
  );

-- kpis: client_id è nullable (KPI possono essere aggregate anche solo per video/attore/usp
-- senza cliente specifico) — chi non è owner/admin/advertiser vede solo righe con client_id valorizzato
-- e appartenente al proprio pod/client.
create policy "kpis_all_owner_admin" on public.kpis
  for all using (public.is_owner_or_admin()) with check (public.is_owner_or_admin());

create policy "kpis_all_advertiser_pod" on public.kpis
  for all using (
    public.current_role() = 'advertiser'
    and client_id in (select id from public.clients where pod_id = public.current_pod_id())
  ) with check (
    public.current_role() = 'advertiser'
    and client_id in (select id from public.clients where pod_id = public.current_pod_id())
  );

create policy "kpis_select_pod" on public.kpis
  for select using (
    public.current_role() in ('pm', 'setter')
    and client_id in (select id from public.clients where pod_id = public.current_pod_id())
  );

create policy "kpis_select_own_client" on public.kpis
  for select using (
    public.current_role() = 'cliente' and client_id = public.current_client_id()
  );

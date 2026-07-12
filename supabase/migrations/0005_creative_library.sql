create table public.videos (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  spoken_copy text,
  hook text,
  body text,
  cta text,
  fingerprint text not null unique,
  duration integer not null,
  storage_url text not null,
  seasonality text[] not null default '{}',
  status text not null default 'analyzing',
  analysis_data jsonb,
  meta_fb_video_id text unique,
  audio_fingerprint text unique,
  audio_fingerprint_tail text unique,
  face_signature double precision[] not null default '{}',
  face_signatures jsonb,
  face_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.actors (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  gender text,
  face_embedding double precision[] not null default '{}',
  region text,
  photo_url text,
  created_at timestamptz not null default now()
);

create table public.usps (
  id uuid primary key default gen_random_uuid(),
  label text not null unique,
  description text not null,
  created_at timestamptz not null default now()
);

create table public.hooks (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  video_id uuid not null references public.videos(id) on delete cascade,
  storage_url text,
  created_at timestamptz not null default now(),
  unique (name, video_id)
);

create table public.video_actors (
  video_id uuid not null references public.videos(id) on delete cascade,
  actor_id uuid not null references public.actors(id) on delete cascade,
  confidence double precision,
  primary key (video_id, actor_id)
);

create table public.video_usps (
  video_id uuid not null references public.videos(id) on delete cascade,
  usp_id uuid not null references public.usps(id) on delete cascade,
  primary key (video_id, usp_id)
);

create table public.client_usps (
  client_id uuid not null references public.clients(id) on delete cascade,
  usp_id uuid not null references public.usps(id) on delete cascade,
  primary key (client_id, usp_id)
);

create table public.video_clients (
  video_id uuid not null references public.videos(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  primary key (video_id, client_id)
);

alter table public.videos enable row level security;
alter table public.actors enable row level security;
alter table public.usps enable row level security;
alter table public.hooks enable row level security;
alter table public.video_actors enable row level security;
alter table public.video_usps enable row level security;
alter table public.client_usps enable row level security;
alter table public.video_clients enable row level security;

create policy "videos_full_creative_staff" on public.videos
  for all using (public.current_role() in ('owner','admin','advertiser'))
  with check (public.current_role() in ('owner','admin','advertiser'));

create policy "actors_full_creative_staff" on public.actors
  for all using (public.current_role() in ('owner','admin','advertiser'))
  with check (public.current_role() in ('owner','admin','advertiser'));

create policy "usps_full_creative_staff" on public.usps
  for all using (public.current_role() in ('owner','admin','advertiser'))
  with check (public.current_role() in ('owner','admin','advertiser'));

create policy "hooks_full_creative_staff" on public.hooks
  for all using (public.current_role() in ('owner','admin','advertiser'))
  with check (public.current_role() in ('owner','admin','advertiser'));

create policy "video_actors_full_creative_staff" on public.video_actors
  for all using (public.current_role() in ('owner','admin','advertiser'))
  with check (public.current_role() in ('owner','admin','advertiser'));

create policy "video_usps_full_creative_staff" on public.video_usps
  for all using (public.current_role() in ('owner','admin','advertiser'))
  with check (public.current_role() in ('owner','admin','advertiser'));

create policy "client_usps_full_creative_staff" on public.client_usps
  for all using (public.current_role() in ('owner','admin','advertiser'))
  with check (public.current_role() in ('owner','admin','advertiser'));

create policy "video_clients_full_creative_staff" on public.video_clients
  for all using (public.current_role() in ('owner','admin','advertiser'))
  with check (public.current_role() in ('owner','admin','advertiser'));

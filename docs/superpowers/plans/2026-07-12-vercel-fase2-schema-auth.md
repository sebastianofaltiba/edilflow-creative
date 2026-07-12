# Vercel/Supabase Migrazione — Fase 2: Schema DB & Auth — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Creare lo schema nativo Supabase (porting 1:1 delle tabelle Prisma esistenti + tabelle `pods`/`profiles` per l'auth) con Row Level Security per i 6 ruoli (owner, admin, pm, advertiser, setter, cliente), pronto per l'API layer (Fase 3) e la migrazione dati reali (Fase 2b, task finale di questo piano).

**Architecture:** Ogni tabella ha RLS abilitata. Tre funzioni helper `SECURITY DEFINER` (`current_role()`, `current_pod_id()`, `current_client_id()`) leggono il profilo dell'utente autenticato bypassando RLS su `profiles` (evita ricorsione). Un trigger su `auth.users` crea automaticamente la riga `profiles` al signup. Un trigger su `profiles` impedisce che un utente cambi da solo `ruolo`/`pod_id`/`client_id` (solo owner/admin possono farlo), prevenendo privilege escalation.

**Tech Stack:** PostgreSQL (Supabase), SQL migrations applicate via `psql` diretto sulla connection string Supabase

---

## Mappatura permessi per ruolo (riferimento per tutte le policy sotto)

| Tabella | owner/admin | pm | advertiser | setter | cliente |
|---|---|---|---|---|---|
| `pods` | full | select (solo il proprio) | select (solo il proprio) | select (solo il proprio) | no |
| `profiles` | full | select/update solo se stesso (non ruolo/pod/client) | idem | idem | idem |
| `clients` | full | select+update (solo pod proprio) | select (solo pod proprio) | select (solo pod proprio) | select (solo il proprio client) |
| `geo_zones` | full | select | select | select | no |
| `videos`, `actors`, `usps`, `hooks`, join `video_actors`/`video_usps`/`client_usps`/`video_clients` | full | no | full | no | no |
| `meta_campaign_links`, `meta_ad_links`, `kpis` | full | select (solo pod proprio) | full (solo pod proprio) | select (solo pod proprio) | select (solo il proprio client) |
| `app_settings` | full | no | no | no | no |

Nota: la libreria creativa (video/attori/USP/hook) resta riservata a owner/admin/advertiser, coerente con la Fase 1 dell'auth JWT (branch `feature/crm-fase1-auth`, ora superata ma la mappatura ruoli-permessi resta valida come riferimento).

---

## Task 1: Funzioni helper e trigger di base

**Files:**
- Create: `supabase/migrations/0001_helpers.sql`

- [ ] **Step 1: Scrivere la migration**

```sql
-- supabase/migrations/0001_helpers.sql

create extension if not exists "pgcrypto";

-- Funzioni "language plpgsql" (non "sql"): plpgsql risolve i riferimenti a
-- tabelle/funzioni a runtime, non alla creazione — permette di creare questi
-- helper prima che "profiles" esista (creata nel Task 4), senza dover
-- riordinare l'intera sequenza di migration. "language sql" invece valida
-- le relazioni referenziate già alla CREATE FUNCTION e fallirebbe qui.

-- Legge il ruolo dell'utente autenticato bypassando RLS (evita ricorsione
-- quando le policy di altre tabelle devono controllare il ruolo).
create or replace function public.current_role()
returns text
language plpgsql
security definer
set search_path = public
stable
as $$
begin
  return (select ruolo from public.profiles where id = auth.uid());
end;
$$;

create or replace function public.current_pod_id()
returns uuid
language plpgsql
security definer
set search_path = public
stable
as $$
begin
  return (select pod_id from public.profiles where id = auth.uid());
end;
$$;

create or replace function public.current_client_id()
returns uuid
language plpgsql
security definer
set search_path = public
stable
as $$
begin
  return (select client_id from public.profiles where id = auth.uid());
end;
$$;

create or replace function public.is_owner_or_admin()
returns boolean
language plpgsql
security definer
set search_path = public
stable
as $$
begin
  return coalesce((select ruolo from public.profiles where id = auth.uid()) in ('owner', 'admin'), false);
end;
$$;
```

- [ ] **Step 2: Applicare la migration**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
psql "$SUPABASE_DB_URL" -f supabase/migrations/0001_helpers.sql
```

- [ ] **Step 3: Verificare che le funzioni esistano**

```bash
psql "$SUPABASE_DB_URL" -c "\df public.current_role"
```

Expected: la funzione compare nell'elenco.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/0001_helpers.sql
git commit -m "feat(db): add RLS helper functions"
```

---

## Task 2: Tabelle `pods` e `geo_zones`

**Files:**
- Create: `supabase/migrations/0002_pods_geozones.sql`

- [ ] **Step 1: Scrivere la migration**

```sql
-- supabase/migrations/0002_pods_geozones.sql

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
```

- [ ] **Step 2: Applicare**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
psql "$SUPABASE_DB_URL" -f supabase/migrations/0002_pods_geozones.sql
```

- [ ] **Step 3: Verificare**

```bash
psql "$SUPABASE_DB_URL" -c "\dt public.pods public.geo_zones"
psql "$SUPABASE_DB_URL" -c "select tablename, policyname from pg_policies where tablename in ('pods','geo_zones');"
```

Expected: entrambe le tabelle esistono, 5 policy totali elencate.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/0002_pods_geozones.sql
git commit -m "feat(db): add pods and geo_zones tables with RLS"
```

---

## Task 3: Tabella `clients`

**Files:**
- Create: `supabase/migrations/0003_clients.sql`

- [ ] **Step 1: Scrivere la migration**

```sql
-- supabase/migrations/0003_clients.sql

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
```

- [ ] **Step 2: Applicare**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
psql "$SUPABASE_DB_URL" -f supabase/migrations/0003_clients.sql
```

- [ ] **Step 3: Verificare**

```bash
psql "$SUPABASE_DB_URL" -c "\d public.clients"
psql "$SUPABASE_DB_URL" -c "select policyname from pg_policies where tablename = 'clients';"
```

Expected: tabella con tutte le colonne, 4 policy elencate.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/0003_clients.sql
git commit -m "feat(db): add clients table with pod-scoped RLS"
```

---

## Task 4: Tabella `profiles` + trigger auto-provisioning e anti-escalation

**Files:**
- Create: `supabase/migrations/0004_profiles.sql`

- [ ] **Step 1: Scrivere la migration**

```sql
-- supabase/migrations/0004_profiles.sql

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  nome text not null,
  ruolo text not null check (ruolo in ('owner','admin','pm','advertiser','setter','cliente')),
  pod_id uuid references public.pods(id),
  client_id uuid unique references public.clients(id),
  attivo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "profiles_all_owner_admin" on public.profiles
  for all using (public.is_owner_or_admin()) with check (public.is_owner_or_admin());

create policy "profiles_select_own" on public.profiles
  for select using (id = auth.uid());

create policy "profiles_update_own" on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

-- Crea automaticamente il profilo quando un utente si registra su Supabase Auth.
-- Ruolo di default "cliente" (il meno privilegiato): owner/admin lo promuovono dopo.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, nome, ruolo)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'nome', new.email), 'cliente');
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Impedisce che un utente non owner/admin cambi da solo ruolo/pod/client
-- (altrimenti un utente "cliente" potrebbe auto-promuoversi a "owner").
create or replace function public.prevent_role_escalation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- auth.uid() è NULL fuori dal contesto Supabase Auth (connessione diretta
  -- psql/service role): raggiungerlo richiede comunque la password del DB,
  -- quindi è già un canale privilegiato — bypassa il controllo.
  if auth.uid() is null then
    return new;
  end if;
  if public.is_owner_or_admin() then
    return new;
  end if;
  if new.ruolo is distinct from old.ruolo
     or new.pod_id is distinct from old.pod_id
     or new.client_id is distinct from old.client_id then
    raise exception 'Solo owner/admin possono modificare ruolo, pod_id o client_id';
  end if;
  return new;
end;
$$;

create trigger prevent_role_escalation_trigger
  before update on public.profiles
  for each row execute function public.prevent_role_escalation();
```

- [ ] **Step 2: Applicare**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
psql "$SUPABASE_DB_URL" -f supabase/migrations/0004_profiles.sql
```

- [ ] **Step 3: Verificare trigger e tabella**

```bash
psql "$SUPABASE_DB_URL" -c "\d public.profiles"
psql "$SUPABASE_DB_URL" -c "select tgname from pg_trigger where tgrelid = 'public.profiles'::regclass;"
```

Expected: tabella con check constraint sul ruolo, trigger `prevent_role_escalation_trigger` elencato.

- [ ] **Step 4: Test funzionale del trigger anti-escalation**

Questo test verifica che un utente non-admin non possa auto-promuoversi. Va eseguito dopo che esiste almeno un utente reale (Task 8, seed owner) — per ora si verifica solo che la funzione sia installata correttamente:

```bash
psql "$SUPABASE_DB_URL" -c "\df public.prevent_role_escalation"
```

Expected: la funzione compare nell'elenco. Il test end-to-end del blocco effettivo avviene nel Task 8 dopo aver creato utenti reali.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/0004_profiles.sql
git commit -m "feat(db): add profiles table with auto-provisioning and anti-escalation trigger"
```

---

## Task 5: Libreria creativa (`videos`, `actors`, `usps`, `hooks` + join tables)

**Files:**
- Create: `supabase/migrations/0005_creative_library.sql`

- [ ] **Step 1: Scrivere la migration**

```sql
-- supabase/migrations/0005_creative_library.sql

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
```

- [ ] **Step 2: Applicare**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
psql "$SUPABASE_DB_URL" -f supabase/migrations/0005_creative_library.sql
```

- [ ] **Step 3: Verificare**

```bash
psql "$SUPABASE_DB_URL" -c "\dt public.videos public.actors public.usps public.hooks public.video_actors public.video_usps public.client_usps public.video_clients"
```

Expected: 8 tabelle elencate.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/0005_creative_library.sql
git commit -m "feat(db): add creative library tables (videos, actors, usps, hooks) with RLS"
```

---

## Task 6: Meta Ads (`meta_campaign_links`, `meta_ad_links`) e `kpis`

**Files:**
- Create: `supabase/migrations/0006_meta_kpis.sql`

- [ ] **Step 1: Scrivere la migration**

```sql
-- supabase/migrations/0006_meta_kpis.sql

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
```

- [ ] **Step 2: Applicare**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
psql "$SUPABASE_DB_URL" -f supabase/migrations/0006_meta_kpis.sql
```

- [ ] **Step 3: Verificare**

```bash
psql "$SUPABASE_DB_URL" -c "\dt public.meta_campaign_links public.meta_ad_links public.kpis"
psql "$SUPABASE_DB_URL" -c "select tablename, count(*) from pg_policies where tablename in ('meta_campaign_links','meta_ad_links','kpis') group by tablename;"
```

Expected: 3 tabelle, 4 policy ciascuna (12 totali).

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/0006_meta_kpis.sql
git commit -m "feat(db): add meta campaign/ad links and kpis tables with pod-scoped RLS"
```

---

## Task 7: `app_settings`

**Files:**
- Create: `supabase/migrations/0007_app_settings.sql`

- [ ] **Step 1: Scrivere la migration**

```sql
-- supabase/migrations/0007_app_settings.sql

create table public.app_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

alter table public.app_settings enable row level security;

create policy "app_settings_owner_admin_only" on public.app_settings
  for all using (public.is_owner_or_admin()) with check (public.is_owner_or_admin());
```

- [ ] **Step 2: Applicare**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
psql "$SUPABASE_DB_URL" -f supabase/migrations/0007_app_settings.sql
```

- [ ] **Step 3: Verificare**

```bash
psql "$SUPABASE_DB_URL" -c "\dt public.app_settings"
psql "$SUPABASE_DB_URL" -c "select policyname from pg_policies where tablename = 'app_settings';"
```

Expected: tabella esiste, 1 policy.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/0007_app_settings.sql
git commit -m "feat(db): add app_settings table (owner/admin only)"
```

---

## Task 8: Creare il primo utente owner e verificare il trigger anti-escalation

**Files:**
- Nessuno (operazioni via Supabase Auth API, non file di codice)

- [ ] **Step 1: Creare l'utente owner reale via Supabase Auth Admin API**

```bash
curl -s -X POST "https://fopmngcdguavazotfygu.supabase.co/auth/v1/admin/users" \
  -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
  -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@edilflow.it","password":"<password scelta dall'\''utente>","email_confirm":true,"user_metadata":{"nome":"Admin EdilFlow"}}'
```

Expected: risposta JSON con l'utente creato e un `id` (uuid). Il trigger `on_auth_user_created` crea automaticamente la riga `profiles` con `ruolo='cliente'`.

- [ ] **Step 2: Promuovere l'utente a owner (via connessione diretta, bypassa RLS)**

```bash
psql "$SUPABASE_DB_URL" -c "update public.profiles set ruolo = 'owner' where email = 'admin@edilflow.it';"
```

- [ ] **Step 3: Verificare**

```bash
psql "$SUPABASE_DB_URL" -c "select id, email, ruolo from public.profiles where email = 'admin@edilflow.it';"
```

Expected: `ruolo` = `owner`.

- [ ] **Step 4: Verificare che il trigger anti-escalation blocchi un self-update**

Questo step conferma che la protezione funziona: un utente con ruolo 'cliente' non può cambiare da solo il proprio ruolo. Si crea un utente di test, si prova a farlo auto-promuovere impersonandolo (via `SET request.jwt.claims`), e si verifica il blocco.

```bash
psql "$SUPABASE_DB_URL" <<'EOF'
-- crea un utente di test con ruolo cliente
insert into auth.users (id, email) values ('00000000-0000-0000-0000-000000000001', 'test-escalation@edilflow.it')
on conflict (id) do nothing;
insert into public.profiles (id, email, nome, ruolo) values
  ('00000000-0000-0000-0000-000000000001', 'test-escalation@edilflow.it', 'Test', 'cliente')
on conflict (id) do update set ruolo = 'cliente';

-- impersona quell'utente e prova ad auto-promuoversi a owner
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000001"}';
update public.profiles set ruolo = 'owner' where id = '00000000-0000-0000-0000-000000000001';
EOF
```

Expected: l'`UPDATE` fallisce con l'errore `Solo owner/admin possono modificare ruolo, pod_id o client_id` (dal trigger `prevent_role_escalation_trigger`).

- [ ] **Step 5: Pulire l'utente di test**

```bash
psql "$SUPABASE_DB_URL" -c "delete from auth.users where email = 'test-escalation@edilflow.it';"
```

Expected: la riga `profiles` collegata viene rimossa automaticamente (`on delete cascade`).

---

## Task 9 (gate esplicito — richiede conferma esplicita e specifica dell'utente prima di ogni singolo comando che tocca il VPS): Migrazione dati reali dal VPS

**Questo task tocca il database di produzione live sul VPS (in sola lettura — nessun `UPDATE`/`DELETE` lato VPS in nessuno step). Nonostante sia sola lettura, richiede comunque conferma esplicita e puntuale per ciascun comando, non una autorizzazione generica.**

Pattern usato per ogni tabella: la query di export (`\copy ... to stdout with csv`) viene scritta in un file locale via heredoc a virgolette singole (`<<'SQL'`, niente interpolazione di shell), poi eseguita sul VPS passandola come stdin a `psql` dentro il container (`docker exec -i ... psql ... < file.sql`), il CSV che torna in stdout viene mandato via pipe direttamente a `psql "$SUPABASE_DB_URL" -c "\copy ... from stdin with csv"` in locale. Nessun file intermedio, nessun quoting annidato su più livelli di shell.

Verificato sul DB di produzione (query di sola lettura, confermata dall'utente): la tabella di join `_VideoUSPs` ha colonna `A`→`USP.id`, `B`→`Video.id`; `_ClientUSPs` ha `A`→`Client.id`, `B`→`USP.id`. Lo script sotto usa questo mapping esatto.

Nota: la tabella `clients` su Supabase ha una colonna `pod_id` che non esiste nello schema Prisma attuale (i pod sono un concetto nuovo, introdotto in questa migrazione) — i clienti migrati avranno `pod_id = null` e andranno assegnati manualmente a un pod dopo la migrazione (fuori scope di questo task).

**Files:**
- Create: `scripts/migrate-to-supabase/01-geo-zones.sh`
- Create: `scripts/migrate-to-supabase/02-clients.sh`
- Create: `scripts/migrate-to-supabase/03-videos.sh`
- Create: `scripts/migrate-to-supabase/04-actors.sh`
- Create: `scripts/migrate-to-supabase/05-usps.sh`
- Create: `scripts/migrate-to-supabase/06-hooks.sh`
- Create: `scripts/migrate-to-supabase/07-video-actors.sh`
- Create: `scripts/migrate-to-supabase/08-video-usps.sh`
- Create: `scripts/migrate-to-supabase/09-client-usps.sh`
- Create: `scripts/migrate-to-supabase/10-video-clients.sh`
- Create: `scripts/migrate-to-supabase/11-meta-campaign-links.sh`
- Create: `scripts/migrate-to-supabase/12-meta-ad-links.sh`
- Create: `scripts/migrate-to-supabase/13-kpis.sh`
- Create: `scripts/migrate-to-supabase/14-app-settings.sh`

Ordine di esecuzione: rispetta le dipendenze da foreign key (geo_zones → clients → videos/actors/usps → hooks → join tables → meta_* → kpis → app_settings, come numerato nei nomi file).

- [ ] **Step 1: `geo_zones` (nessuna dipendenza)**

```bash
cat > /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/01-geo-zones.sh <<'SCRIPT'
#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","label","latitude","longitude","radiusKm" from "GeoZone") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy geo_zones(id,label,latitude,longitude,radius_km) from stdin with csv"
SCRIPT
chmod +x /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/01-geo-zones.sh
```

**Prima di eseguire, chiedere conferma esplicita all'utente per questo comando specifico** (mostragli il contenuto del file), poi:

```bash
bash /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/01-geo-zones.sh
```

Expected: nessun errore, righe copiate = numero di GeoZone esistenti sul VPS.

- [ ] **Step 2: `clients` (dipende da geo_zones)**

```bash
cat > /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/02-clients.sh <<'SCRIPT'
#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","name","referente","projectManager","indirizzo","raggioKm","budgetGiornaliero","setter","obiettivoAppuntamenti","orariAppuntamenti","durataAppuntamenti","distanzaAppuntamenti","zoneOperative","latitude","longitude","metaAdAccountId","metaAdAccountName","metaCampaignPrefix","attivo","geoZoneId","createdAt" from "Client") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy clients(id,name,referente,project_manager,indirizzo,raggio_km,budget_giornaliero,setter,obiettivo_appuntamenti,orari_appuntamenti,durata_appuntamenti,distanza_appuntamenti,zone_operative,latitude,longitude,meta_ad_account_id,meta_ad_account_name,meta_campaign_prefix,attivo,geo_zone_id,created_at) from stdin with csv"
SCRIPT
chmod +x /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/02-clients.sh
```

**Conferma esplicita richiesta**, poi:

```bash
bash /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/02-clients.sh
```

- [ ] **Step 3: `videos` (nessuna dipendenza)**

```bash
cat > /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/03-videos.sh <<'SCRIPT'
#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","name","description","spokenCopy","hook","body","cta","fingerprint","duration","storageUrl","seasonality","status","analysisData","metaFbVideoId","audioFingerprint","audioFingerprintTail","faceSignature","faceSignatures","faceCount","createdAt","updatedAt" from "Video") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy videos(id,name,description,spoken_copy,hook,body,cta,fingerprint,duration,storage_url,seasonality,status,analysis_data,meta_fb_video_id,audio_fingerprint,audio_fingerprint_tail,face_signature,face_signatures,face_count,created_at,updated_at) from stdin with csv"
SCRIPT
chmod +x /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/03-videos.sh
```

**Conferma esplicita richiesta**, poi:

```bash
bash /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/03-videos.sh
```

- [ ] **Step 4: `actors` (nessuna dipendenza)**

```bash
cat > /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/04-actors.sh <<'SCRIPT'
#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","name","gender","faceEmbedding","region","photoUrl","createdAt" from "Actor") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy actors(id,name,gender,face_embedding,region,photo_url,created_at) from stdin with csv"
SCRIPT
chmod +x /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/04-actors.sh
```

**Conferma esplicita richiesta**, poi:

```bash
bash /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/04-actors.sh
```

- [ ] **Step 5: `usps` (nessuna dipendenza)**

```bash
cat > /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/05-usps.sh <<'SCRIPT'
#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","label","description","createdAt" from "USP") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy usps(id,label,description,created_at) from stdin with csv"
SCRIPT
chmod +x /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/05-usps.sh
```

**Conferma esplicita richiesta**, poi:

```bash
bash /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/05-usps.sh
```

- [ ] **Step 6: `hooks` (dipende da videos)**

```bash
cat > /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/06-hooks.sh <<'SCRIPT'
#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","name","videoId","storageUrl","createdAt" from "Hook") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy hooks(id,name,video_id,storage_url,created_at) from stdin with csv"
SCRIPT
chmod +x /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/06-hooks.sh
```

**Conferma esplicita richiesta**, poi:

```bash
bash /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/06-hooks.sh
```

- [ ] **Step 7: `video_actors` (dipende da videos, actors)**

```bash
cat > /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/07-video-actors.sh <<'SCRIPT'
#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "videoId","actorId","confidence" from "VideoActor") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy video_actors(video_id,actor_id,confidence) from stdin with csv"
SCRIPT
chmod +x /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/07-video-actors.sh
```

**Conferma esplicita richiesta**, poi:

```bash
bash /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/07-video-actors.sh
```

- [ ] **Step 8: `video_usps` (dipende da videos, usps — attenzione: A=USP.id, B=Video.id, colonne invertite rispetto al nome tabella)**

```bash
cat > /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/08-video-usps.sh <<'SCRIPT'
#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "B" as video_id, "A" as usp_id from "_VideoUSPs") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy video_usps(video_id,usp_id) from stdin with csv"
SCRIPT
chmod +x /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/08-video-usps.sh
```

**Conferma esplicita richiesta**, poi:

```bash
bash /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/08-video-usps.sh
```

- [ ] **Step 9: `client_usps` (dipende da clients, usps — A=Client.id, B=USP.id, stesso ordine del nome tabella)**

```bash
cat > /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/09-client-usps.sh <<'SCRIPT'
#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "A" as client_id, "B" as usp_id from "_ClientUSPs") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy client_usps(client_id,usp_id) from stdin with csv"
SCRIPT
chmod +x /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/09-client-usps.sh
```

**Conferma esplicita richiesta**, poi:

```bash
bash /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/09-client-usps.sh
```

- [ ] **Step 10: `video_clients` (dipende da videos, clients)**

```bash
cat > /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/10-video-clients.sh <<'SCRIPT'
#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "videoId","clientId" from "VideoClient") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy video_clients(video_id,client_id) from stdin with csv"
SCRIPT
chmod +x /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/10-video-clients.sh
```

**Conferma esplicita richiesta**, poi:

```bash
bash /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/10-video-clients.sh
```

- [ ] **Step 11: `meta_campaign_links` (dipende da clients, videos)**

```bash
cat > /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/11-meta-campaign-links.sh <<'SCRIPT'
#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","fbCampaignId","fbCampaignName","clientId","videoId","principalFbAdId","status","fbActive","firstSeenAt","decidedAt" from "MetaCampaignLink") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy meta_campaign_links(id,fb_campaign_id,fb_campaign_name,client_id,video_id,principal_fb_ad_id,status,fb_active,first_seen_at,decided_at) from stdin with csv"
SCRIPT
chmod +x /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/11-meta-campaign-links.sh
```

**Conferma esplicita richiesta**, poi:

```bash
bash /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/11-meta-campaign-links.sh
```

- [ ] **Step 12: `meta_ad_links` (dipende da clients)**

```bash
cat > /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/12-meta-ad-links.sh <<'SCRIPT'
#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","fbAdId","fbAdName","fbAdsetId","fbCampaignId","clientId","firstSeenAt" from "MetaAdLink") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy meta_ad_links(id,fb_ad_id,fb_ad_name,fb_adset_id,fb_campaign_id,client_id,first_seen_at) from stdin with csv"
SCRIPT
chmod +x /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/12-meta-ad-links.sh
```

**Conferma esplicita richiesta**, poi:

```bash
bash /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/12-meta-ad-links.sh
```

- [ ] **Step 13: `kpis` (dipende da videos, clients, actors, usps)**

```bash
cat > /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/13-kpis.sh <<'SCRIPT'
#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "id","videoId","clientId","actorId","uspId","impressions","clicks","ctr","spend","dateRange","createdAt" from "KPI") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy kpis(id,video_id,client_id,actor_id,usp_id,impressions,clicks,ctr,spend,date_range,created_at) from stdin with csv"
SCRIPT
chmod +x /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/13-kpis.sh
```

**Conferma esplicita richiesta**, poi:

```bash
bash /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/13-kpis.sh
```

- [ ] **Step 14: `app_settings` (nessuna dipendenza)**

```bash
cat > /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/14-app-settings.sh <<'SCRIPT'
#!/bin/bash
set -euo pipefail
cat > /tmp/export_query.sql <<'SQL'
\copy (select "key","value","updatedAt" from "AppSetting") to stdout with csv
SQL
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" < /tmp/export_query.sql \
  | psql "$SUPABASE_DB_URL" -c "\copy app_settings(key,value,updated_at) from stdin with csv"
SCRIPT
chmod +x /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/14-app-settings.sh
```

**Conferma esplicita richiesta**, poi:

```bash
bash /Users/sebastiano/Desktop/edilflow-creative/scripts/migrate-to-supabase/14-app-settings.sh
```

Nota: `AppSetting` contiene `ghlAccessToken` e potenzialmente altri token — verificare dopo la copia che nessun valore sensibile sia stato loggato in chiaro nell'output del comando (i CSV `\copy` non stampano a schermo, restano nel flusso tra i due `psql`, ma verificare comunque).

- [ ] **Step 15: Verificare i conteggi righe dopo il caricamento**

```bash
psql "$SUPABASE_DB_URL" -c "
  select 'geo_zones' t, count(*) from public.geo_zones
  union all select 'clients', count(*) from public.clients
  union all select 'videos', count(*) from public.videos
  union all select 'actors', count(*) from public.actors
  union all select 'usps', count(*) from public.usps
  union all select 'hooks', count(*) from public.hooks
  union all select 'video_actors', count(*) from public.video_actors
  union all select 'video_usps', count(*) from public.video_usps
  union all select 'client_usps', count(*) from public.client_usps
  union all select 'video_clients', count(*) from public.video_clients
  union all select 'meta_campaign_links', count(*) from public.meta_campaign_links
  union all select 'meta_ad_links', count(*) from public.meta_ad_links
  union all select 'kpis', count(*) from public.kpis
  union all select 'app_settings', count(*) from public.app_settings
  order by 1;"
```

Confrontare con i conteggi sul VPS (**conferma esplicita richiesta anche per questa query di sola lettura**):

```bash
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  "docker exec -i \$(docker ps -qf name=postgres) psql -U edilflow -d edilflow" <<'SQL'
select 'GeoZone' t, count(*) from "GeoZone"
union all select 'Client', count(*) from "Client"
union all select 'Video', count(*) from "Video"
union all select 'Actor', count(*) from "Actor"
union all select 'USP', count(*) from "USP"
union all select 'Hook', count(*) from "Hook"
union all select 'VideoActor', count(*) from "VideoActor"
union all select '_VideoUSPs', count(*) from "_VideoUSPs"
union all select '_ClientUSPs', count(*) from "_ClientUSPs"
union all select 'VideoClient', count(*) from "VideoClient"
union all select 'MetaCampaignLink', count(*) from "MetaCampaignLink"
union all select 'MetaAdLink', count(*) from "MetaAdLink"
union all select 'KPI', count(*) from "KPI"
union all select 'AppSetting', count(*) from "AppSetting"
order by 1;
SQL
```

Expected: ogni coppia di conteggi (Supabase / VPS) combacia esattamente.

- [ ] **Step 16: Commit degli script di migrazione (non dei dati)**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add scripts/migrate-to-supabase/
git commit -m "feat(db): add production data migration scripts"
```

---

## Verification Checklist

- [ ] Tutte le 16 tabelle esistono su Supabase con RLS abilitata
- [ ] Le funzioni helper (`current_role`, `current_pod_id`, `current_client_id`, `is_owner_or_admin`) funzionano
- [ ] Il trigger `on_auth_user_created` crea automaticamente un profilo al signup
- [ ] Il trigger anti-escalation blocca un utente non-admin che prova a cambiare il proprio ruolo (verificato nel Task 8)
- [ ] Esiste almeno un utente reale con `ruolo='owner'`
- [ ] (Task 9, dopo conferma) i conteggi righe combaciano tra VPS e Supabase per ogni tabella migrata

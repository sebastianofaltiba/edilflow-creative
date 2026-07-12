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

create extension if not exists "pgcrypto";

-- Funzioni "language plpgsql" (non "sql"): plpgsql risolve i riferimenti a
-- tabelle/funzioni a runtime, non alla creazione — permette di creare questi
-- helper prima che "profiles" esista (creata nel Task 4), senza dover
-- riordinare l'intera sequenza di migration.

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

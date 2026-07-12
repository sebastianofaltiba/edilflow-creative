insert into storage.buckets (id, name, public)
values ('edilflow-videos', 'edilflow-videos', false)
on conflict (id) do nothing;

create policy "storage_creative_staff_select" on storage.objects
  for select using (
    bucket_id = 'edilflow-videos'
    and public.current_role() in ('owner','admin','advertiser')
  );

create policy "storage_creative_staff_insert" on storage.objects
  for insert with check (
    bucket_id = 'edilflow-videos'
    and public.current_role() in ('owner','admin','advertiser')
  );

create policy "storage_creative_staff_update" on storage.objects
  for update using (
    bucket_id = 'edilflow-videos'
    and public.current_role() in ('owner','admin','advertiser')
  );

create policy "storage_creative_staff_delete" on storage.objects
  for delete using (
    bucket_id = 'edilflow-videos'
    and public.current_role() in ('owner','admin','advertiser')
  );

-- 圖片與附件改存雲端儲存空間（Supabase Storage）
--
-- 原本圖片整張塞在卡片內容裡，改一個字就要把整張卡片（連同所有截圖）重新上傳。
-- 執行這段之後，App 會自動把圖片搬到這個儲存空間，卡片只留參照，同步會小很多。
--
-- 沒執行也不會壞：App 偵測到儲存空間不能用，就維持原本的做法（圖片留在卡片裡）。
-- 可重複執行。

-- 1) 私有的儲存空間（不公開，只有登入的本人讀得到）
insert into storage.buckets (id, name, public)
values ('assets', 'assets', false)
on conflict (id) do nothing;

-- 2) 存取政策：每個人只能存取「以自己的使用者 id 命名」的資料夾
--    檔案路徑為 <使用者 id>/<檔案內容雜湊>
drop policy if exists "assets_select_own" on storage.objects;
create policy "assets_select_own" on storage.objects
  for select to authenticated
  using (bucket_id = 'assets' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "assets_insert_own" on storage.objects;
create policy "assets_insert_own" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'assets' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "assets_update_own" on storage.objects;
create policy "assets_update_own" on storage.objects
  for update to authenticated
  using (bucket_id = 'assets' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'assets' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "assets_delete_own" on storage.objects;
create policy "assets_delete_own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'assets' and (storage.foldername(name))[1] = auth.uid()::text);

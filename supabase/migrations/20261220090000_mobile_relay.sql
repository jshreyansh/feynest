-- Feynest on the phone: the relay between a Mac and the phones paired with it.
--
-- One row per Mac. A Mac listens on the private Realtime broadcast topic
-- 'feynest:mac:<mac_id>'; the policies below let only the account that owns
-- the row join or send on it. Nothing sent on the topic is stored, and every
-- message after pairing is sealed end to end by the Mac and the phone, so the
-- relay never sees a chat.

create table if not exists public.mobile_macs (
  mac_id text primary key check (char_length(mac_id) between 8 and 64),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) <= 120),
  updated_at timestamptz not null default now()
);

alter table public.mobile_macs enable row level security;

create policy "mobile_macs: read own" on public.mobile_macs
  for select to authenticated using (user_id = (select auth.uid()));

create policy "mobile_macs: add own" on public.mobile_macs
  for insert to authenticated with check (user_id = (select auth.uid()));

create policy "mobile_macs: rename own" on public.mobile_macs
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create policy "mobile_macs: remove own" on public.mobile_macs
  for delete to authenticated using (user_id = (select auth.uid()));

-- Realtime Authorization: private broadcast channels for one's own Macs only.
create policy "mobile relay: listen on own Macs" on realtime.messages
  for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and exists (
      select 1 from public.mobile_macs m
      where m.user_id = (select auth.uid())
        and (select realtime.topic()) = 'feynest:mac:' || m.mac_id
    )
  );

create policy "mobile relay: send on own Macs" on realtime.messages
  for insert to authenticated
  with check (
    realtime.messages.extension = 'broadcast'
    and exists (
      select 1 from public.mobile_macs m
      where m.user_id = (select auth.uid())
        and (select realtime.topic()) = 'feynest:mac:' || m.mac_id
    )
  );

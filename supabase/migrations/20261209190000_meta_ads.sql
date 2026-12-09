-- Catálogo de anuncios de Meta (nombre y si es video), para mostrarlos por nombre en vez de por número y para el
-- cruce "qué videos traen a los leads que responden" de Calidad de datos. Lo llena syncMetaForms (botón Meta / cron).
create table if not exists public.meta_ads (
  id          text primary key,
  name        text not null,
  campaign_id text,
  adset_id    text,
  status      text,
  is_video    boolean not null default false,
  synced_at   timestamptz not null default now()
);
alter table public.meta_ads enable row level security;
drop policy if exists meta_ads_team_read on public.meta_ads;
create policy meta_ads_team_read on public.meta_ads for select to authenticated using (public.is_team_member());
revoke all on public.meta_ads from anon, authenticated;
grant select on public.meta_ads to authenticated;

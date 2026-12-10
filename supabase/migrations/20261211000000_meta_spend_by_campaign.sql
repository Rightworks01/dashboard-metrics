-- Suma del gasto de Meta guardado por campaña (toda la historia), para el cuadre nocturno contra el total que
-- da Meta (`reconcileMetaSpend` en capa1-base/conexiones/meta/sync.ts). Solo service role.
create or replace function public.meta_spend_by_campaign()
returns table(campaign_id text, spend numeric, first_day date)
language sql
stable
set search_path = public
as $$
  select d.campaign_id, sum(d.spend)::numeric, min(d.date)
  from public.meta_ads_daily d
  where d.campaign_id is not null
  group by d.campaign_id;
$$;

revoke execute on function public.meta_spend_by_campaign() from public, anon, authenticated;
grant execute on function public.meta_spend_by_campaign() to service_role;

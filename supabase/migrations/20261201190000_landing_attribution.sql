-- Atribución ESTIMADA para leads que entran por la landing (no por formulario instantáneo): GHL los recibe sin
-- adId/campaignId, así que el dashboard mostraba la inversión de esas campañas con 0 leads.
-- Regla (aprobada por la dueña el 2026-12-01, mientras la landing no reenvíe los UTM): contacto SIN atribución con la
-- etiqueta 'landing vercel' → se asigna a un anuncio de una campaña cuyo nombre diga "website" o "landing" y que
-- tuvo datos ese día (día de la cuenta de Meta). Entre los anuncios de ese día se reparte según los leads que Meta
-- reportó por anuncio (primero el que tiene más leads reportados sin cubrir; empate → más inversión).
-- Es una aproximación: `contacts.attribution_inferred = true` la marca, y si GHL manda después la atribución real,
-- esa manda (ver upsertContacts). Si ese día aún no hay datos de Meta, el contacto espera a la siguiente corrida.

alter table public.contacts add column if not exists attribution_inferred boolean not null default false;

create or replace function public.infer_landing_attribution()
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  c record;
  pick record;
  n int := 0;
begin
  for c in
    select k.id, public.local_day(k.created_at) as d
    from public.contacts k
    where k.meta_ad_id is null
      and k.tags @> array['landing vercel']
    order by k.created_at
  loop
    select a.ad_id, a.campaign_id, a.adset_id into pick
    from public.meta_ads_daily a
    join public.meta_campaigns mc on mc.id = a.campaign_id
    where a.date = c.d
      and mc.name ~* '(website|landing)'
      and (a.spend > 0 or a.leads_reported > 0)
    order by
      a.leads_reported - (
        select count(*) from public.contacts x
        where x.attribution_inferred and x.meta_ad_id = a.ad_id and public.local_day(x.created_at) = c.d
      ) desc,
      a.spend desc
    limit 1;
    if pick.ad_id is not null then
      update public.contacts
        set meta_ad_id = pick.ad_id, meta_campaign_id = pick.campaign_id, meta_adset_id = pick.adset_id,
            attribution_inferred = true
        where id = c.id;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

revoke all on function public.infer_landing_attribution() from public, anon, authenticated;
grant execute on function public.infer_landing_attribution() to service_role;

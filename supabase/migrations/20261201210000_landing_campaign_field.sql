-- La landing manda el ID de la campaña (parámetro utm_id) a un custom field de GHL ("Meta Campaign ID"); el dashboard
-- lo guarda en contacts.meta_campaign_id. El ID del anuncio no llega (la dueña no lo necesita), pero la vista cuenta
-- por anuncio, así que dentro de ESA campaña se elige un anuncio repartiendo según los leads que Meta reportó ese día
-- (si ese día no hay datos, el día con datos más cercano hacia atrás). Sin campaña: la regla por etiqueta de antes.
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
    select k.id, k.meta_campaign_id as cid, public.local_day(k.created_at) as d
    from public.contacts k
    where k.meta_ad_id is null
      and (k.meta_campaign_id is not null or k.tags @> array['landing vercel'])
    order by k.created_at
  loop
    pick := null;
    if c.cid is not null then
      select a.ad_id, a.campaign_id, a.adset_id into pick
      from public.meta_ads_daily a
      where a.campaign_id = c.cid and a.date <= c.d and (a.spend > 0 or a.leads_reported > 0)
      order by
        a.date desc,
        a.leads_reported - (
          select count(*) from public.contacts x
          where x.attribution_inferred and x.meta_ad_id = a.ad_id and public.local_day(x.created_at) = a.date
        ) desc,
        a.spend desc
      limit 1;
    else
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
    end if;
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

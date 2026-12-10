-- Gasto de Meta de las campañas que NO trajeron leads al CRM en el rango (Reportes → Gasto por agente). Ese gasto no
-- se le cobra a ningún agente (no hay leads que asignar), pero se reporta para que el total cuadre con lo gastado en Meta:
-- consumido por agentes + leads sin agente + campañas sin leads = gasto total. Solo quien ve todo (como agents_consumption).
create or replace function public.campaigns_spend_without_leads(p_from date, p_to date)
returns table(campaign_id text, campaign_name text, spend numeric)
language plpgsql stable security definer set search_path to ''
as $$
#variable_conflict use_column
begin
  if not public.is_team_member() or public.my_agent_scope() is not null then
    raise exception 'acceso solo para el equipo' using errcode = '42501';
  end if;
  return query
  with l as (
    select distinct x.campaign_id as cid
    from public.leads_list(p_from, p_to, null, 'todos', null, null, 100000) x where x.campaign_id is not null
  )
  select m.key, c.name, m.spend
  from public.metrics_rollup_unchecked(p_from, p_to, 'campaign', null) m
  left join public.meta_campaigns c on c.id = m.key
  where m.spend > 0 and m.key is not null and m.key not in (select cid from l);
end $$;

revoke all on function public.campaigns_spend_without_leads(date, date) from public, anon;
grant execute on function public.campaigns_spend_without_leads(date, date) to authenticated;

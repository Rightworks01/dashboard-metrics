-- Gasto por agente separado por campaña (Reportes → Gasto por agente con «Gasto por línea de trabajo»): la app
-- agrupa las campañas por línea (la línea vive en la app: campaign_lines + palabras del nombre). Misma regla y
-- permiso que agents_consumption (solo quien ve todo). assigned_to null = leads sin agente (no se cobran).
create or replace function public.agents_consumption_campaigns(p_from date, p_to date)
returns table(agent_id text, campaign_id text, campaign_name text, leads bigint, consumed numeric)
language plpgsql stable security definer set search_path to ''
as $$
#variable_conflict use_column
begin
  if not public.is_team_member() or public.my_agent_scope() is not null then
    raise exception 'acceso solo para el equipo' using errcode = '42501';
  end if;
  return query
  with l as (
    select x.* from public.leads_list(p_from, p_to, null, 'todos', null, null, 100000) x where x.campaign_id is not null
  ),
  tot as (select l.campaign_id as cid, count(*) as n from l group by l.campaign_id),
  r as (
    select m.key as rk, m.spend as rs, m.leads_ghl as rl
    from public.metrics_rollup_unchecked(p_from, p_to, 'campaign', (select array_agg(tot.cid) from tot)) m
  ),
  k as (
    select tot.cid, case when greatest(coalesce(r.rl, 0), tot.n) > 0
      then coalesce(r.rs, 0) / greatest(coalesce(r.rl, 0), tot.n) else 0 end as cpl
    from tot left join r on r.rk = tot.cid
  )
  select l.assigned_to, l.campaign_id, max(l.campaign_name), count(*), sum(k.cpl)
  from l join k on k.cid = l.campaign_id
  group by l.assigned_to, l.campaign_id;
end $$;

revoke all on function public.agents_consumption_campaigns(date, date) from public, anon;
grant execute on function public.agents_consumption_campaigns(date, date) to authenticated;

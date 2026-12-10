-- «Mi consumo» / Presupuesto por agente / Gasto por agente / CPL en vivo / pagos con comprobante.
-- Regla del consumo: SOLO los leads de Meta asignados en el CRM al agente (contacts.assigned_to), cada uno completo.
-- Cada lead cuesta el CPL real de su campaña en el mismo rango: gasto de Meta ÷ TODOS los leads de esa campaña
-- que llegaron al CRM en el rango (de todos los agentes y sin agente). Rango por fecha de entrada (cohorte).

-- 1) Consumo de UN agente, una fila por lead.
-- Permiso: miembro que ve todo (sin agent_id) → cualquier agente; un agente → solo él mismo.
-- A un agente NO se le devuelven el gasto ni el total de leads de la campaña (null), aunque llame por la API.
-- leads_list es invoker: dentro de esta función definer corre como dueño y no queda filtrada por la RLS del agente,
-- por eso el CPL usa todos los leads de la campaña aunque quien mira sea un agente.
-- people/share/range_followers_pending se conservan por compatibilidad (share = 1).
create or replace function public.agent_consumption(p_from date, p_to date, p_agent text)
returns table(
  contact_id uuid, id_ghl text, name text, created_at timestamptz, campaign_id text, campaign_name text,
  assigned_to text, people text[], share numeric, has_cita boolean, appointment_at timestamptz,
  appointment_status text, won boolean, campaign_cpl numeric, campaign_spend numeric, campaign_leads bigint,
  range_followers_pending bigint
)
language plpgsql stable security definer set search_path to ''
as $$
#variable_conflict use_column
declare
  v_scope text := public.my_agent_scope();
  v_full boolean := v_scope is null;
begin
  if not public.is_team_member() or (v_scope is not null and v_scope is distinct from p_agent) then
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
    select tot.cid, greatest(coalesce(r.rl, 0), tot.n) as leads, coalesce(r.rs, 0) as spend
    from tot left join r on r.rk = tot.cid
  )
  select l.id, l.id_ghl, l.name, l.created_at, l.campaign_id, l.campaign_name, l.assigned_to, array[l.assigned_to],
    1::numeric,
    l.has_cita, l.appointment_at, l.appointment_status, l.opp_status = 'won',
    case when k.leads > 0 then k.spend / k.leads end,
    case when v_full then k.spend end,
    case when v_full then k.leads end,
    0::bigint
  from l join k on k.cid = l.campaign_id
  where l.assigned_to = p_agent;
end $$;

revoke all on function public.agent_consumption(date, date, text) from public, anon;
grant execute on function public.agent_consumption(date, date, text) to authenticated;

-- 2) Todos los agentes a la vez (Reportes → Gasto por agente). assigned_to null = leads sin agente (no se cobran).
create or replace function public.agents_consumption(p_from date, p_to date)
returns table(agent_id text, leads bigint, consumed numeric)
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
  select l.assigned_to, count(*), sum(k.cpl)
  from l join k on k.cid = l.campaign_id
  group by l.assigned_to;
end $$;

revoke all on function public.agents_consumption(date, date) from public, anon;
grant execute on function public.agents_consumption(date, date) to authenticated;

-- 3) CPL en vivo para todo el equipo (también cuentas de agente), SIN devolver gasto ni total de leads.
-- spend_synced_at = última vez que se guardó gasto de Meta; last_lead_at = último lead de Meta que entró.
create or replace function public.live_cpl(p_from date, p_to date, p_campaigns text[])
returns table(campaign_id text, cpl numeric, spend_synced_at timestamptz, last_lead_at timestamptz)
language plpgsql stable security definer set search_path to ''
as $$
#variable_conflict use_column
begin
  if not public.is_team_member() then
    raise exception 'acceso solo para el equipo' using errcode = '42501';
  end if;
  return query
  with r as (
    select m.key as k, m.spend as s, m.leads_ghl as n
    from public.metrics_rollup_unchecked(p_from, p_to, 'campaign', p_campaigns) m
  ),
  f as (
    select (select max(d.synced_at) from public.meta_ads_daily d) as sa,
           (select max(c.created_at) from public.contacts c where c.meta_ad_id is not null) as la
  )
  select r.k, case when r.n > 0 then r.s / r.n end, f.sa, f.la
  from r cross join f
  where p_campaigns is null or r.k = any(p_campaigns)
  union all
  select null, null, f.sa, f.la from f;   -- fila de frescura (siempre presente)
end $$;

revoke all on function public.live_cpl(date, date, text[]) from public, anon;
grant execute on function public.live_cpl(date, date, text[]) to authenticated;

-- 4) Pagos del presupuesto de cada agente, con comprobante opcional (bucket privado `receipts`).
-- amount / paid_at / reference los propone el OCR del navegador y la persona los confirma; ocr_text = texto leído.
-- Escritura solo con service role (Server Actions con permiso).
create table if not exists public.budget_payments (
  id               uuid primary key default gen_random_uuid(),
  agent_id         text not null,
  amount           numeric(12, 2),
  paid_at          date,
  reference        text,
  notes            text,
  file_path        text,
  file_name        text,
  ocr_text         text,
  uploaded_by      uuid,
  uploaded_by_email text,
  created_at       timestamptz not null default now()
);
create index if not exists budget_payments_agent_idx on public.budget_payments (agent_id, paid_at);

alter table public.budget_payments enable row level security;
revoke all on public.budget_payments from anon, authenticated;
grant select on public.budget_payments to authenticated;
drop policy if exists budget_payments_read on public.budget_payments;
create policy budget_payments_read on public.budget_payments for select to authenticated
  using (public.is_team_member() and (public.my_agent_scope() is null or agent_id = public.my_agent_scope()));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

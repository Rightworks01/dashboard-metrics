-- Respuestas de los formularios (Facebook o landing): GHL las guarda en custom fields del contacto.
--   contacts.custom_fields = { "<id del campo>": "<valor>" } (solo campos con valor)
--   crm_custom_fields      = catálogo id → nombre (de GHL /locations/:id/customFields)
-- Se muestran en Audiencia (por pregunta y por lead).
alter table public.contacts add column if not exists custom_fields jsonb not null default '{}'::jsonb;

create table if not exists public.crm_custom_fields (
  id         text primary key,
  name       text not null,
  field_key  text,
  synced_at  timestamptz not null default now()
);
alter table public.crm_custom_fields enable row level security;
drop policy if exists crm_custom_fields_team_read on public.crm_custom_fields;
create policy crm_custom_fields_team_read on public.crm_custom_fields for select to authenticated using (public.is_team_member());
revoke all on public.crm_custom_fields from anon, authenticated;
grant select on public.crm_custom_fields to authenticated;

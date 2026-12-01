-- Qué formulario llenó cada lead, y qué campos tiene ese formulario, para mostrar en Audiencia SOLO lo que el lead
-- llenó (no todos los custom fields de GHL).
--   lead_forms     = formularios: 'survey:<id>' / 'form:<id>' (GHL, de sus envíos) o 'fb:<id>' (formulario instantáneo
--                    de Facebook, de sus preguntas). field_ids = custom fields de GHL que pertenecen al formulario.
--   meta_ad_forms  = anuncio → formulario instantáneo que usa.
--   contacts.form_id = formulario de GHL que envió el contacto (el primero). Los de Facebook se resuelven por anuncio.
create table if not exists public.lead_forms (
  id         text primary key,
  source     text not null,
  name       text not null,
  field_ids  text[] not null default '{}',
  questions  jsonb not null default '[]'::jsonb,
  synced_at  timestamptz not null default now()
);
create table if not exists public.meta_ad_forms (
  ad_id      text primary key,
  form_id    text not null,
  synced_at  timestamptz not null default now()
);
alter table public.contacts add column if not exists form_id text;

alter table public.lead_forms enable row level security;
alter table public.meta_ad_forms enable row level security;
drop policy if exists lead_forms_team_read on public.lead_forms;
create policy lead_forms_team_read on public.lead_forms for select to authenticated using (public.is_team_member());
drop policy if exists meta_ad_forms_team_read on public.meta_ad_forms;
create policy meta_ad_forms_team_read on public.meta_ad_forms for select to authenticated using (public.is_team_member());
revoke all on public.lead_forms, public.meta_ad_forms from anon, authenticated;
grant select on public.lead_forms, public.meta_ad_forms to authenticated;

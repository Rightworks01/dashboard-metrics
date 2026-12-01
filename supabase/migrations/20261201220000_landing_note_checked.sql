-- Marca de "ya se leyó la nota de la landing de este contacto" (utm_id → campaña real), para no pedirla a GHL en cada
-- sincronización. Ver capa1-base/conexiones/ghl/landing-notes.ts.
alter table public.contacts add column if not exists landing_note_checked_at timestamptz;

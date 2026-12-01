import { ghlGet, ghlLocationId } from "@base/conexiones/ghl/client";
import { logError, logInfo } from "@base/conexiones/log";
import { supabaseAdmin, upsertRows } from "@base/conexiones/supabase/admin";

// Envíos de surveys y formularios de GHL: dicen QUÉ formulario llenó cada contacto y con qué campos.
// Requiere los scopes surveys.readonly y forms.readonly en el Private Integration Token.

type Kind = "survey" | "form";
type Submission = {
  contactId?: string; surveyId?: string; formId?: string; createdAt?: string;
  others?: Record<string, unknown> | null;
};
type Page = { submissions?: Submission[]; meta?: { nextPage?: number | null } };

const DAYS = 90;
const MAX_PAGES = 20;
const day = (d: Date) => d.toISOString().slice(0, 10);

async function names(kind: Kind): Promise<Map<string, string>> {
  const res = await ghlGet<Record<string, { id: string; name?: string }[] | undefined>>(`/${kind}s/`, { locationId: ghlLocationId(), limit: 50 });
  return new Map((res[`${kind}s`] ?? []).map((f) => [f.id, f.name?.trim() || f.id]));
}

async function submissions(kind: Kind): Promise<Submission[]> {
  const out: Submission[] = [];
  const now = new Date();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await ghlGet<Page>(`/${kind}s/submissions`, {
      locationId: ghlLocationId(), limit: 100, page,
      startAt: day(new Date(now.getTime() - DAYS * 86_400_000)), endAt: day(new Date(now.getTime() + 86_400_000)),
    });
    out.push(...(res.submissions ?? []));
    if (!res.meta?.nextPage || (res.submissions ?? []).length === 0) break;
  }
  return out;
}

/** Guarda los formularios de GHL con sus campos y marca en cada contacto el primero que envió. */
export async function syncGhlSubmissions(): Promise<{ forms: number; contacts: number }> {
  const db = supabaseAdmin();
  const { data: catalog, error } = await db.from("crm_custom_fields").select("id").returns<{ id: string }[]>();
  if (error) throw new Error(`crm_custom_fields: ${error.message}`);
  const fieldIds = new Set((catalog ?? []).map((f) => f.id));

  const forms = new Map<string, { source: Kind; name: string; fields: Set<string> }>();
  const firstByContact = new Map<string, { formId: string; at: string }>();
  for (const kind of ["survey", "form"] as const) {
    let subs: Submission[];
    let formNames: Map<string, string>;
    try {
      [subs, formNames] = await Promise.all([submissions(kind), names(kind).catch(() => new Map<string, string>())]);
    } catch (e) {
      logError("ghl.submissions", e, { kind }); // p. ej. falta el scope: el otro tipo sigue
      continue;
    }
    for (const s of subs) {
      const rawId = kind === "survey" ? s.surveyId : s.formId;
      if (!rawId) continue;
      const id = `${kind}:${rawId}`;
      const form = forms.get(id) ?? { source: kind, name: formNames.get(rawId) ?? rawId, fields: new Set<string>() };
      // `others` trae las respuestas con el ID del custom field como clave (más datos técnicos, que se descartan)
      for (const key of Object.keys(s.others ?? {})) if (fieldIds.has(key)) form.fields.add(key);
      forms.set(id, form);
      if (s.contactId) {
        const at = s.createdAt ?? "";
        const prev = firstByContact.get(s.contactId);
        if (!prev || at < prev.at) firstByContact.set(s.contactId, { formId: id, at });
      }
    }
  }

  const syncedAt = new Date().toISOString();
  await upsertRows("lead_forms", [...forms.entries()].map(([id, f]) => ({
    id, source: f.source === "survey" ? "ghl_survey" : "ghl_form", name: f.name, field_ids: [...f.fields], synced_at: syncedAt,
  })), "id");

  // Un update por formulario (pocos formularios; `.in()` en lotes)
  const byForm = new Map<string, string[]>();
  for (const [contact, v] of firstByContact) byForm.set(v.formId, [...(byForm.get(v.formId) ?? []), contact]);
  for (const [formId, contacts] of byForm) {
    for (let i = 0; i < contacts.length; i += 150) {
      const { error: updError } = await db.from("contacts").update({ form_id: formId }).in("id_ghl", contacts.slice(i, i + 150));
      if (updError) throw new Error(`contacts.form_id: ${updError.message}`);
    }
  }
  logInfo("ghl.submissions", { forms: forms.size, contacts: firstByContact.size, fields: [...forms.values()].map((f) => f.fields.size) });
  return { forms: forms.size, contacts: firstByContact.size };
}

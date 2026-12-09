import "server-only";
import { supabaseServer } from "@base/conexiones/supabase/server";

// Respuestas de los formularios (Facebook o landing): custom fields del contacto en GHL, guardados en
// contacts.custom_fields ({ id: valor }) con sus nombres en crm_custom_fields. Lo usa Audiencia.

export type FieldAnswer = { fieldId: string; question: string; answer: string };

// Campos que no son respuestas del lead (ya se muestran en otro lado o son internos del dashboard)
const HIDDEN = new Set(["estado", "states", "state", "meta campaign id", "utm_id", "utm id"]);

export type LeadForm = { id: string; name: string; source: "facebook" | "ghl_survey" | "ghl_form" | "desconocido" };
export type LeadAnswers = { form: LeadForm | null; answers: FieldAnswer[] };

const SOURCE_LABEL: Record<LeadForm["source"], string> = {
  facebook: "Formulario de Facebook", ghl_survey: "Survey de la landing", ghl_form: "Formulario de GHL", desconocido: "Formulario no identificado",
};
export const formLabel = (f: LeadForm | null): string => (f ? (f.source === "desconocido" ? SOURCE_LABEL.desconocido : `${SOURCE_LABEL[f.source]} · ${f.name}`) : SOURCE_LABEL.desconocido);

type ContactRow = {
  id: string; custom_fields: Record<string, unknown> | null; form_id: string | null;
  meta_ad_id: string | null; meta_campaign_id: string | null; attribution_inferred: boolean;
};
type FormRow = { id: string; source: string; name: string; field_ids: string[] };

/**
 * Lo que llenó cada lead (id del contacto → formulario + respuestas). Solo los campos del formulario que ese lead
 * envió: survey / formulario de GHL (`contacts.form_id`, de los envíos) o formulario instantáneo de Facebook (por su
 * anuncio, `meta_ad_forms`). Si del formulario no se conocen los campos, se deducen: los que llenó al menos la
 * mitad de los leads de ese mismo origen y que no pertenecen a otro formulario.
 */
export async function getLeadAnswers(contactIds: string[]): Promise<Map<string, LeadAnswers>> {
  const out = new Map<string, LeadAnswers>();
  if (contactIds.length === 0) return out;
  const supabase = await supabaseServer();
  const [catalog, formsRes, adFormsRes] = await Promise.all([
    supabase.from("crm_custom_fields").select("id, name").order("name"),
    supabase.from("lead_forms").select("id, source, name, field_ids"),
    supabase.from("meta_ad_forms").select("ad_id, form_id"),
  ]);
  if (catalog.error) throw new Error(`crm_custom_fields: ${catalog.error.message}`);
  if (formsRes.error) throw new Error(`lead_forms: ${formsRes.error.message}`);
  if (adFormsRes.error) throw new Error(`meta_ad_forms: ${adFormsRes.error.message}`);
  const names = new Map(((catalog.data ?? []) as { id: string; name: string }[])
    .filter((f) => !HIDDEN.has(f.name.trim().toLowerCase()))
    .map((f) => [f.id, f.name.trim()]));
  const forms = new Map(((formsRes.data ?? []) as FormRow[]).map((f) => [f.id, f]));
  const adForm = new Map(((adFormsRes.data ?? []) as { ad_id: string; form_id: string }[]).map((a) => [a.ad_id, `fb:${a.form_id}`]));

  const contacts: ContactRow[] = [];
  // lotes pequeños: `.in()` va en la URL
  for (let i = 0; i < contactIds.length; i += 150) {
    const { data, error } = await supabase.from("contacts")
      .select("id, custom_fields, form_id, meta_ad_id, meta_campaign_id, attribution_inferred").in("id", contactIds.slice(i, i + 150));
    if (error) throw new Error(`contacts.custom_fields: ${error.message}`);
    contacts.push(...((data ?? []) as ContactRow[]));
  }

  const filled = (c: ContactRow): string[] =>
    [...names.keys()].filter((id) => { const v = c.custom_fields?.[id]; return typeof v === "string" && v.trim() !== ""; });
  const ghlForms = [...forms.values()].filter((f) => f.source !== "facebook" && f.field_ids.some((id) => names.has(id)));

  // Origen de cada lead:
  //  1) el survey / formulario de GHL que envió (`form_id`). OJO: GHL registra los leads de Facebook como envíos de un
  //     formulario "fb-<subcuenta>", que no dice cuál fue: para esos se usa el formulario instantáneo de su anuncio;
  //  2) el formulario de Facebook de su anuncio (salvo anuncio estimado, como en los leads de landing);
  //  3) sin dato: el formulario de GHL cuyos campos más coinciden con lo que llenó; si ninguno, "?" por campaña.
  const originOf = (c: ContactRow): string => {
    const ghl = c.form_id && !c.form_id.startsWith("form:fb-") ? c.form_id : null;
    if (ghl) return ghl;
    const fb = !c.attribution_inferred && c.meta_ad_id ? adForm.get(c.meta_ad_id) : undefined;
    if (fb) return fb;
    const mine = new Set(filled(c));
    let best: { id: string; hits: number } | null = null;
    for (const f of ghlForms) {
      const hits = f.field_ids.filter((id) => mine.has(id)).length;
      if (hits > 0 && (!best || hits > best.hits)) best = { id: f.id, hits };
    }
    return best?.id ?? `?:${c.meta_campaign_id ?? ""}`;
  };

  const groups = new Map<string, ContactRow[]>();
  for (const c of contacts) {
    const origin = originOf(c);
    groups.set(origin, [...(groups.get(origin) ?? []), c]);
  }

  for (const [origin, members] of groups) {
    const form = forms.get(origin);
    const fields = new Set((form?.field_ids ?? []).filter((id) => names.has(id)));
    if (!form || form.source === "facebook") {
      // Facebook: GHL guarda cada pregunta en un campo que no siempre se llama igual ("¿Quién sería el beneficiario…?" →
      // "Beneficiario"), así que a los emparejados por nombre se suman los que llenó la mayoría de ESE formulario.
      // Origen desconocido: solo esa deducción.
      const counts = new Map<string, number>();
      for (const c of members) for (const id of filled(c)) counts.set(id, (counts.get(id) ?? 0) + 1);
      const min = Math.max(1, Math.ceil(members.length / 2));
      for (const [id, n] of counts) if (n >= min) fields.add(id);
    }
    const info: LeadForm = form
      ? { id: form.id, name: form.name, source: (form.source in SOURCE_LABEL ? form.source : "desconocido") as LeadForm["source"] }
      : { id: origin, name: "", source: "desconocido" };
    for (const c of members) {
      const answers = filled(c).filter((id) => fields.has(id))
        .map((id) => ({ fieldId: id, question: names.get(id)!, answer: String(c.custom_fields![id]).trim() }));
      out.set(c.id, { form: info, answers });
    }
  }
  return out;
}

export type QuestionStats = {
  fieldId: string; question: string; responses: number;
  /** Respuestas más repetidas; vacío si es texto libre (casi todas distintas). */
  top: { answer: string; count: number }[];
  others: number; // respuestas fuera de `top`
  freeText: boolean;
};
export type FormStats = { form: LeadForm | null; label: string; leads: number; questions: QuestionStats[] };

const TOP_ANSWERS = 6;

/** Por formulario y pregunta: cuántos la llenaron y qué respondieron. Formularios de más a menos leads. */
export function formStats(answersByLead: Map<string, LeadAnswers>): FormStats[] {
  const byForm = new Map<string, { form: LeadForm | null; label: string; leads: number;
    fields: Map<string, { question: string; counts: Map<string, number>; responses: number }> }>();
  for (const { form, answers } of answersByLead.values()) {
    const label = formLabel(form);
    const g = byForm.get(label) ?? { form, label, leads: 0, fields: new Map() };
    g.leads++;
    for (const a of answers) {
      const f = g.fields.get(a.fieldId) ?? { question: a.question, counts: new Map<string, number>(), responses: 0 };
      f.responses++;
      f.counts.set(a.answer, (f.counts.get(a.answer) ?? 0) + 1);
      g.fields.set(a.fieldId, f);
    }
    byForm.set(label, g);
  }
  return [...byForm.values()].map((g) => ({
    form: g.form, label: g.label, leads: g.leads,
    questions: [...g.fields.entries()].map(([fieldId, f]) => {
      // Texto libre: casi cada lead escribió algo distinto (nombres, comentarios); no tiene sentido contarlo
      const freeText = f.counts.size > TOP_ANSWERS && f.counts.size > f.responses * 0.6;
      const sorted = [...f.counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const top = freeText ? [] : sorted.slice(0, TOP_ANSWERS).map(([answer, count]) => ({ answer, count }));
      return { fieldId, question: f.question, responses: f.responses, top, others: f.responses - top.reduce((s2, t) => s2 + t.count, 0), freeText };
    }).sort((a, b) => b.responses - a.responses || a.question.localeCompare(b.question)),
  })).sort((a, b) => b.leads - a.leads);
}

// ── Rango de edad (reportes) ────────────────────────────────────────────────────────────────────────────────
// Campos de GHL que guardan la edad que dijo el lead. Coinciden por nombre: "¿en que rango de edad te encuentras?"
// (formularios de Facebook) y "¿Qué edad tiene actualmente?" (survey de la landing).
const AGE_FIELD = /rango de edad|que edad tiene/;
const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** "25-34", "25 – 34 años", "de 25 a 34" → "25–34 años"; "56 años o más" → "56 años o más"; otro texto, tal cual. */
export function ageLabel(raw: string): string {
  const nums = raw.match(/\d{1,3}/g)?.map(Number) ?? [];
  if (nums.length >= 2) return `${nums[0]}–${nums[1]} años`;
  if (nums.length === 1) return /mas|\+|mayor/.test(plain(raw)) ? `${nums[0]} años o más` : /menos|menor/.test(plain(raw)) ? `Menos de ${nums[0]} años` : `${nums[0]} años`;
  return raw.trim();
}

export type AgeMetrics = { code: string; name: string; leads: number; responded: number; appointments: number; won: number };

/** Leads por rango de edad, con cuántos respondieron, tuvieron cita y se ganaron. `missing` = leads sin edad. */
export async function getLeadsByAge(
  leads: { id: string; responded: boolean; has_cita: boolean; opp_status: string | null }[],
): Promise<{ ranges: AgeMetrics[]; missing: number; fields: string[] }> {
  if (leads.length === 0) return { ranges: [], missing: 0, fields: [] };
  const supabase = await supabaseServer();
  const { data: catalog, error } = await supabase.from("crm_custom_fields").select("id, name");
  if (error) throw new Error(`crm_custom_fields: ${error.message}`);
  const ageFields = ((catalog ?? []) as { id: string; name: string }[]).filter((f) => AGE_FIELD.test(plain(f.name)));
  const ages = new Map<string, string>();
  for (let i = 0; i < leads.length; i += 150) {
    const { data, error: cError } = await supabase.from("contacts").select("id, custom_fields").in("id", leads.slice(i, i + 150).map((l) => l.id));
    if (cError) throw new Error(`contacts.custom_fields: ${cError.message}`);
    for (const c of (data ?? []) as { id: string; custom_fields: Record<string, unknown> | null }[]) {
      const value = ageFields.map((f) => c.custom_fields?.[f.id]).find((v): v is string => typeof v === "string" && v.trim() !== "");
      if (value) ages.set(c.id, ageLabel(value));
    }
  }
  const byRange = new Map<string, AgeMetrics>();
  let missing = 0;
  for (const l of leads) {
    const label = ages.get(l.id);
    if (!label) { missing++; continue; }
    const r = byRange.get(label) ?? { code: label, name: label, leads: 0, responded: 0, appointments: 0, won: 0 };
    r.leads++;
    if (l.responded) r.responded++;
    if (l.has_cita) r.appointments++;
    if (l.opp_status === "won") r.won++;
    byRange.set(label, r);
  }
  return { ranges: [...byRange.values()], missing, fields: ageFields.map((f) => f.name) };
}

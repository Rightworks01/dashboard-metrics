import "server-only";
import { supabaseServer } from "@base/conexiones/supabase/server";

// Respuestas de los formularios (Facebook o landing): custom fields del contacto en GHL, guardados en
// contacts.custom_fields ({ id: valor }) con sus nombres en crm_custom_fields. Lo usa Audiencia.

export type FieldAnswer = { fieldId: string; question: string; answer: string };

// Campos que no son respuestas del lead (ya se muestran en otro lado o son internos del dashboard)
const HIDDEN = new Set(["estado", "states", "state", "meta campaign id", "utm_id", "utm id"]);

/** Respuestas por lead (id del contacto → lista en el orden del catálogo). Solo campos con valor y con nombre. */
export async function getLeadAnswers(contactIds: string[]): Promise<Map<string, FieldAnswer[]>> {
  const out = new Map<string, FieldAnswer[]>();
  if (contactIds.length === 0) return out;
  const supabase = await supabaseServer();
  const { data: catalog, error: catError } = await supabase.from("crm_custom_fields").select("id, name").order("name");
  if (catError) throw new Error(`crm_custom_fields: ${catError.message}`);
  const names = new Map(((catalog ?? []) as { id: string; name: string }[])
    .filter((f) => !HIDDEN.has(f.name.trim().toLowerCase()))
    .map((f) => [f.id, f.name.trim()]));

  // lotes pequeños: `.in()` va en la URL
  for (let i = 0; i < contactIds.length; i += 150) {
    const { data, error } = await supabase.from("contacts").select("id, custom_fields").in("id", contactIds.slice(i, i + 150));
    if (error) throw new Error(`contacts.custom_fields: ${error.message}`);
    for (const row of (data ?? []) as { id: string; custom_fields: Record<string, unknown> | null }[]) {
      const answers: FieldAnswer[] = [];
      for (const [fieldId, question] of names) {
        const value = row.custom_fields?.[fieldId];
        if (typeof value === "string" && value.trim()) answers.push({ fieldId, question, answer: value.trim() });
      }
      out.set(row.id, answers);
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

const TOP_ANSWERS = 6;

/** Por pregunta: cuántos la llenaron y qué respondieron. De más a menos respondida. */
export function questionStats(answersByLead: Map<string, FieldAnswer[]>): QuestionStats[] {
  const byField = new Map<string, { question: string; counts: Map<string, number>; responses: number }>();
  for (const answers of answersByLead.values()) {
    for (const a of answers) {
      const f = byField.get(a.fieldId) ?? { question: a.question, counts: new Map<string, number>(), responses: 0 };
      f.responses++;
      f.counts.set(a.answer, (f.counts.get(a.answer) ?? 0) + 1);
      byField.set(a.fieldId, f);
    }
  }
  return [...byField.entries()].map(([fieldId, f]) => {
    // Texto libre: casi cada lead escribió algo distinto (nombres, comentarios); no tiene sentido contarlo
    const freeText = f.counts.size > TOP_ANSWERS && f.counts.size > f.responses * 0.6;
    const sorted = [...f.counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const top = freeText ? [] : sorted.slice(0, TOP_ANSWERS).map(([answer, count]) => ({ answer, count }));
    return { fieldId, question: f.question, responses: f.responses, top, others: f.responses - top.reduce((s, t) => s + t.count, 0), freeText };
  }).sort((a, b) => b.responses - a.responses || a.question.localeCompare(b.question));
}

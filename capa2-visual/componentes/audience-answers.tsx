import Link from "next/link";
import { fmtDuration, fmtInt, fmtPct, titleCase } from "@base/util/format";
import type { FormStats, FieldAnswer } from "@base/datos/lead-fields";

/** Barras horizontales simples: una fila por valor, con cuenta y % del total. */
export function CountBars({ rows, total, empty }: { rows: { label: string; count: number; href?: string }[]; total: number; empty: string }) {
  if (rows.length === 0) return <p className="text-sm text-ink-3">{empty}</p>;
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.label} className="text-sm">
          <div className="flex items-baseline justify-between gap-3">
            {r.href
              ? <Link href={r.href} className="min-w-0 truncate text-accent hover:underline" title={r.label}>{r.label}</Link>
              : <span className="min-w-0 truncate text-ink" title={r.label}>{r.label}</span>}
            <span className="shrink-0 tabular-nums text-ink-2">
              <span className="font-medium text-ink">{fmtInt(r.count)}</span> · {fmtPct(total > 0 ? r.count / total : null)}
            </span>
          </div>
          <div className="mt-1 h-1.5 rounded-full bg-surface-2">
            <div className="h-1.5 rounded-full bg-accent" style={{ width: `${total > 0 ? Math.max(2, (r.count / total) * 100) : 0}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Por formulario: una tarjeta por pregunta, con cuántos la respondieron y qué contestaron. */
export function QuestionCards({ forms }: { forms: FormStats[] }) {
  if (forms.every((f) => f.questions.length === 0)) {
    return <p className="text-sm text-ink-3">Todavía no hay respuestas guardadas para estos leads. Si acabas de activar esta sección, pulsa «GHL» y «Meta» en el menú para traerlas.</p>;
  }
  return (
    <div className="space-y-6">
      {forms.filter((f) => f.questions.length > 0).map((f) => (
        <div key={f.label}>
          <h3 className="text-sm font-semibold text-ink">{f.label}</h3>
          <p className="mb-3 mt-0.5 text-xs text-ink-3">{fmtInt(f.leads)} {f.leads === 1 ? "lead" : "leads"}</p>
          <div className="grid gap-4 md:grid-cols-2">
            {f.questions.map((q) => (
              <div key={q.fieldId} className="rounded-xl border border-line bg-surface p-4">
                <h4 className="text-sm font-medium text-ink">{q.question}</h4>
                <p className="mb-3 mt-0.5 text-xs text-ink-3">{fmtInt(q.responses)} de {fmtInt(f.leads)} lo llenaron</p>
                {q.freeText
                  ? <p className="text-sm text-ink-3">Texto libre: casi cada lead escribió algo distinto. Míralo por lead en la tabla de abajo.</p>
                  : <CountBars total={q.responses} empty="Sin respuestas."
                      rows={[...q.top.map((t) => ({ label: t.answer, count: t.count })), ...(q.others > 0 ? [{ label: "Otras respuestas", count: q.others }] : [])]} />}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export type LeadAnswerRow = {
  id: string; name: string | null; href: string; campaign: string | null; source: string; stage: string | null;
  firstContactMs: number | null; responded: boolean; hasCita: boolean; won: boolean; answers: FieldAnswer[];
};

// Calificación del seguimiento, solo por el tiempo hasta el primer contacto de una PERSONA (los automáticos no cuentan)
type Followup = "rapido" | "a_tiempo" | "tardio" | "sin";
const FOLLOWUP: Record<Followup, { label: string; tone: string }> = {
  rapido: { label: "Seguimiento rápido", tone: "bg-good/15 text-good" },
  a_tiempo: { label: "Seguimiento a tiempo", tone: "bg-accent-soft text-accent" },
  tardio: { label: "Seguimiento tardío", tone: "bg-warning-soft text-warning-ink" },
  sin: { label: "Sin seguimiento", tone: "bg-critical/15 text-critical" },
};
export const followup = (ms: number | null): Followup =>
  ms == null ? "sin" : ms <= 5 * 60_000 ? "rapido" : ms <= 60 * 60_000 ? "a_tiempo" : "tardio";
export const FOLLOWUP_LEGEND = "Rápido = una persona lo contactó en 5 min o menos; a tiempo = en 1 hora o menos; tardío = más de 1 hora; sin seguimiento = nadie le ha escrito ni llamado (los mensajes automáticos no cuentan).";

const pill = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium";

/** Una fila por lead: etapa actual en GHL, contactabilidad y todo lo que llenó en el formulario. */
export function LeadAnswersTable({ rows }: { rows: LeadAnswerRow[] }) {
  if (rows.length === 0) return <p className="px-5 pb-5 text-sm text-ink-3">Sin leads en este rango.</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-y border-line bg-surface-2/60 text-xs text-ink-3">
          <tr>
            <th className="px-5 py-2 text-left font-medium">Lead</th>
            <th className="px-3 py-2 text-left font-medium">Etapa actual</th>
            <th className="px-3 py-2 text-left font-medium">Seguimiento</th>
            <th className="px-5 py-2 text-left font-medium">Lo que llenó</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.id} className="align-top">
              <td className="px-5 py-3">
                <Link href={r.href} className="font-medium text-accent hover:underline">{r.name ? titleCase(r.name) : "Sin nombre"}</Link>
                {r.campaign && <div className="mt-0.5 max-w-56 truncate text-xs text-ink-3" title={r.campaign}>{r.campaign}</div>}
                <div className="mt-0.5 max-w-56 truncate text-xs text-ink-3" title={r.source}>{r.source}</div>
              </td>
              <td className="whitespace-nowrap px-3 py-3">
                <span className={`${pill} ${r.won ? "bg-good/15 text-good" : "bg-surface-2 text-ink-2"}`}>{r.stage ?? "Sin oportunidad"}</span>
              </td>
              <td className="px-3 py-3">
                <div className="flex flex-wrap gap-1">
                  <span className={`${pill} ${FOLLOWUP[followup(r.firstContactMs)].tone}`}>{FOLLOWUP[followup(r.firstContactMs)].label}</span>
                  {r.firstContactMs != null && <span className={`${pill} bg-surface-2 text-ink-2`}>1er contacto a los {fmtDuration(r.firstContactMs)}</span>}
                  <span className={`${pill} bg-surface-2 text-ink-2`}>{r.responded ? "Respondió" : "No ha respondido"}</span>
                  {r.hasCita && <span className={`${pill} bg-accent-soft text-accent`}>Con cita</span>}
                </div>
              </td>
              <td className="px-5 py-3">
                {r.answers.length === 0
                  ? <span className="text-ink-3">—</span>
                  : (
                    <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                      {r.answers.map((a) => (
                        <div key={a.fieldId} className="min-w-0">
                          <dt className="truncate text-xs text-ink-3" title={a.question}>{a.question}</dt>
                          <dd className="break-words text-ink">{a.answer}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

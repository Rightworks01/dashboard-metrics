import { fmtInt, fmtPct } from "@base/util/format";
import { PUNTOS_CITA, PUNTOS_RESPUESTA, scoreStates, topState } from "@base/util/demografia";

type StateIn = { code: string; name: string; leads: number; responded: number; appointments: number; won: number };

const th = "px-3 py-2 text-right font-medium";
const td = "px-3 py-2 text-right";

/** Cierre de los reportes: de dónde son los leads que más responden y más citas agendan, con puntaje por estado. */
export function StateDemographics({ states, unmatched }: { states: StateIn[]; unmatched: number }) {
  return <DemographicsTable id="demografia" title="De dónde son los leads" column="Estado" showCode states={states} unmatched={unmatched}
    intro="Por estado de EE. UU." empty="Sin leads con estado en este rango." unmatchedText="leads sin estado reconocible no entran en la tabla." />;
}

/** Lo mismo por rango de edad (el que el lead dijo en el formulario). */
export function AgeDemographics({ ranges, missing, fields }: { ranges: StateIn[]; missing: number; fields: string[] }) {
  return <DemographicsTable id="edad" title="Qué edad tienen los leads" column="Rango de edad" states={ranges} unmatched={missing}
    intro={fields.length ? `Según lo que respondió el lead en: ${fields.map((f) => `«${f}»`).join(" y ")}.` : "No se encontró en GHL un campo de rango de edad."}
    empty="Ningún lead de este rango tiene la edad cargada." unmatchedText="leads sin edad cargada no entran en la tabla." />;
}

function DemographicsTable({ id, title, column, showCode = false, states, unmatched, intro, empty, unmatchedText }: {
  id: string; title: string; column: string; showCode?: boolean; states: StateIn[]; unmatched: number; intro: string; empty: string; unmatchedText: string;
}) {
  const rows = scoreStates(states);
  const total = rows.reduce((s, r) => s + r.leads, 0);
  const tops = [
    { label: "Más leads", s: topState(rows, "leads"), n: (r: (typeof rows)[number]) => `${fmtInt(r.leads)} leads` },
    { label: "Más leads que respondieron", s: topState(rows, "responded"), n: (r: (typeof rows)[number]) => `${fmtInt(r.responded)} respondieron` },
    { label: "Más leads con cita", s: topState(rows, "appointments"), n: (r: (typeof rows)[number]) => `${fmtInt(r.appointments)} con cita` },
    { label: "Mejor puntaje", s: rows[0] && rows[0].score > 0 ? rows[0] : null, n: (r: (typeof rows)[number]) => `${fmtInt(r.score)} puntos` },
  ];
  return (
    <section id={id} className="card min-w-0 scroll-mt-20 overflow-hidden break-inside-avoid">
      <div className="px-5 pt-4">
        <h2 className="text-sm font-semibold text-ink">{title}</h2>
        <p className="mt-0.5 text-xs text-ink-3">
          {intro} Puntaje = {PUNTOS_RESPUESTA} punto por cada lead que respondió + {PUNTOS_CITA} puntos por cada lead que tuvo cita. Ordenado de mayor a menor puntaje.
        </p>
      </div>
      {rows.length === 0 ? <p className="px-5 pb-5 pt-3 text-sm text-ink-3">{empty}</p> : (
        <>
          <div className="grid grid-cols-2 gap-3 px-5 pt-3 md:grid-cols-4">
            {tops.map((t) => (
              <div key={t.label} className="rounded-xl border border-line bg-surface p-3">
                <p className="text-xs text-ink-3">{t.label}</p>
                <p className="mt-1 text-base font-semibold text-ink">{t.s ? t.s.name : "—"}</p>
                <p className="text-xs tabular-nums text-ink-2">{t.s ? t.n(t.s) : "Ninguno todavía"}</p>
              </div>
            ))}
          </div>
          <div className="relative mt-4 overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead className="border-y border-line bg-surface-2/60 text-xs text-ink-3">
                <tr>
                  <th className="px-5 py-2 text-left font-medium">{column}</th>
                  <th className={th}>Leads</th>
                  <th className={th}>% del total</th>
                  <th className={th}>Respondieron</th>
                  <th className={th}>% respuesta</th>
                  <th className={th}>Con cita</th>
                  <th className={th}>% cita</th>
                  <th className={th}>Ganados</th>
                  <th className="px-5 py-2 text-right font-medium">Puntaje</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.code}>
                    <td className="whitespace-nowrap px-5 py-2 text-left">
                      {showCode && <span className="mr-2 inline-block w-7 font-mono text-xs text-ink-3">{r.code}</span>}{r.name}
                    </td>
                    <td className={`${td} font-medium text-ink`}>{fmtInt(r.leads)}</td>
                    <td className={`${td} text-ink-2`}>{fmtPct(total > 0 ? r.leads / total : null)}</td>
                    <td className={`${td} text-ink-2`}>{fmtInt(r.responded)}</td>
                    <td className={`${td} text-ink-2`}>{fmtPct(r.responseRate)}</td>
                    <td className={`${td} text-ink-2`}>{fmtInt(r.appointments)}</td>
                    <td className={`${td} text-ink-2`}>{fmtPct(r.appointmentRate)}</td>
                    <td className={`${td} text-ink-2`}>{fmtInt(r.won)}</td>
                    <td className="px-5 py-2 text-right font-semibold text-ink">{fmtInt(r.score)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {unmatched > 0 && <p className="px-5 py-3 text-xs text-ink-3">{fmtInt(unmatched)} {unmatchedText}</p>}
    </section>
  );
}

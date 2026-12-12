import Link from "next/link";
import { after } from "next/server";
import { accesoA } from "@cuentas/roles";
import { Card, ErrorNote, Kpi, NoAccessNote } from "@visual/componentes/ui";
import { ReportTabs } from "@visual/componentes/report-tabs";
import { AutoSubmitSelect } from "@visual/componentes/auto-submit-select";
import { LocalTime } from "@visual/componentes/local-time";
import { PrintButton } from "@base/acciones/report-actions";
import { getAgentsSpend, type AgentSpendRow, type NoLeadSpend } from "@base/datos/agent-budget";
import { getCrmUsers } from "@base/datos/crm-users";
import { getFixedLines } from "@base/datos/campaign-lines";
import { rangePresets, resolveRange } from "@base/datos/metrics";
import { refreshMetaSpendIfStale } from "@base/conexiones/meta/live";
import { logError } from "@base/conexiones/log";
import { agentLabel } from "@base/util/agente";
import { fmtDay, fmtInt, fmtMoney } from "@base/util/format";
import { LINEA_ORDER, LINEAS, parseLinea, resolveLine, type Linea } from "@base/util/lineas";
import { viewerToday } from "@base/util/viewer-zone";

export const dynamic = "force-dynamic";
export const metadata = { title: "Gasto por agente · Reportes · Right Works" };

// Reportes → «Gasto por agente» (solo admins): TODOS los agentes a la vez, con la misma regla que «Mi consumo»
// (cada lead asignado al CPL real de su campaña en el rango) y lo pagado por cada uno (acumulado). `?linea=` filtra
// las campañas de una línea de trabajo (o `sin`). También reporta el gasto de las campañas que no trajeron leads (no se
// cobra a nadie) para que el total cuadre con lo gastado en Meta.
type SearchParams = Promise<{ from?: string; to?: string; linea?: string }>;
const input = "w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-ink shadow-sm outline-none focus:border-accent";
const th = "px-3 py-2 text-right font-medium";
const td = "px-3 py-2 text-right tabular-nums";

export default async function GastoPorAgentePage({ searchParams }: { searchParams: SearchParams }) {
  if (!(await accesoA("reportes"))) return <NoAccessNote what="Reportes" />;
  const params = await searchParams;
  const { from, to } = await resolveRange(params.from, params.to);
  const today = await viewerToday();
  const lineaSel: Linea | "sin" | null = params.linea === "sin" ? "sin" : parseLinea(params.linea);
  const lineLabel = lineaSel === "sin" ? "Sin línea" : lineaSel ? LINEAS[lineaSel].short : null;
  const qs = (over: Record<string, string>) => new URLSearchParams({ from, to, ...(lineaSel ? { linea: lineaSel } : {}), ...over }).toString();
  after(refreshMetaSpendIfStale);

  let rows: AgentSpendRow[];
  let noLeads: NoLeadSpend[];
  let names: Map<string, string>;
  try {
    const [users, fixed] = await Promise.all([getCrmUsers(), getFixedLines()]);
    names = new Map(users.map((u) => [u.id, u.name]));
    const keep = lineaSel
      ? (id: string, name: string | null) => {
        const line = resolveLine(name, fixed.get(id)).line;
        return lineaSel === "sin" ? !line : line === lineaSel;
      }
      : null;
    ({ rows, noLeads } = await getAgentsSpend(from, to, keep));
  } catch (error) {
    logError("reportes.agentes", error, { from, to, lineaSel });
    return <ErrorNote scope="reportes.agentes" what="el gasto por agente" />;
  }

  const agents = rows.filter((r) => r.agentId);
  const unassigned = rows.find((r) => !r.agentId);
  const tot = agents.reduce((t, r) => ({ leads: t.leads + r.leads, consumed: t.consumed + r.consumed, paid: t.paid + r.paid }), { leads: 0, consumed: 0, paid: 0 });
  const noLeadSpend = noLeads.reduce((t, c) => t + c.spend, 0);
  const totalSpend = tot.consumed + (unassigned?.consumed ?? 0) + noLeadSpend; // = gasto de Meta del rango
  const generatedAt = new Date().toISOString();

  return (
    <div className="space-y-5">
      <header className="print:hidden">
        <h1 className="text-xl font-semibold tracking-tight text-ink">Reportes</h1>
        <p className="mt-0.5 text-sm text-ink-3">Consumo de presupuesto de todos los agentes, por los leads de Meta que tienen asignados</p>
        <div className="mt-4"><ReportTabs active="agentes" query={`from=${from}&to=${to}`} /></div>
      </header>

      <form method="get" action="/reportes/agentes" className="card space-y-3 p-5 print:hidden">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_auto] lg:items-end">
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-ink">Desde</span>
            <input key={`from-${from}`} type="date" name="from" defaultValue={from} max={today} className={input} />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-ink">Hasta</span>
            <input key={`to-${to}`} type="date" name="to" defaultValue={to} max={today} className={input} />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-ink">Gasto por línea de trabajo</span>
            <AutoSubmitSelect name="linea" defaultValue={lineaSel ?? ""} ariaLabel="Gasto por línea de trabajo"
              className={`${input} ${lineaSel ? "border-accent font-medium text-accent" : ""}`}>
              <option value="">Todas las líneas</option>
              {LINEA_ORDER.map((l) => <option key={l} value={l}>Solo {LINEAS[l].short}</option>)}
              <option value="sin">Sin línea</option>
            </AutoSubmitSelect>
          </label>
          <button type="submit" className="rounded-lg bg-ink px-4 py-1.5 text-sm font-medium text-plane hover:opacity-90">Calcular</button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-xs text-ink-3">Atajos:</span>
          {rangePresets(today).map((p) => (
            <Link key={p.label} href={`/reportes/agentes?${qs({ from: p.from, to: p.to })}`}
              className={`rounded-lg px-2.5 py-1 font-medium ${from === p.from && to === p.to ? "bg-accent text-white" : "text-ink-2 hover:bg-surface-2"}`}>
              {p.label}
            </Link>
          ))}
        </div>
        <p className="text-xs text-ink-3">
          Cada lead de Meta asignado en el CRM a un agente cuesta el CPL real de su campaña en estas fechas (gasto de Meta ÷ todos los
          leads de la campaña que llegaron al CRM). Lo pagado es la suma de todos los pagos registrados de cada agente, sin filtrar por fecha.
        </p>
      </form>

      <section className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-ink-3">Gasto por agente · Right Works</p>
          <h2 className="text-2xl font-semibold tracking-tight text-ink">Todos los agentes{lineLabel ? ` · ${lineLabel}` : ""}</h2>
          <p className="mt-0.5 text-sm text-ink-2">Leads asignados del {fmtDay(from)} al {fmtDay(to)}{lineLabel ? ` · línea: ${lineLabel}` : " · todas las líneas"}</p>
        </div>
        <PrintButton label="Descargar reporte en PDF" />
      </section>
      <p className="hidden text-xs text-ink-2 print:block">Datos al <LocalTime iso={generatedAt} showZone />.</p>

      <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Consumido por los agentes" value={fmtMoney(tot.consumed)} accent hint={`${fmtInt(tot.leads)} leads asignados`} />
        <Kpi label="Pagado (registrado)" value={fmtMoney(tot.paid)} hint="Suma de los pagos de todos los agentes" />
        <Kpi label="Gasto total en Meta" value={fmtMoney(totalSpend)}
          hint={noLeadSpend > 0 ? `${fmtMoney(noLeadSpend)} en campañas sin leads` : "Todas las campañas trajeron leads"} />
        <Kpi label="Leads sin agente" value={fmtInt(unassigned?.leads ?? 0)} critical={(unassigned?.leads ?? 0) > 0}
          hint={`${fmtMoney(unassigned?.consumed ?? 0)} que no se cobran a nadie`} href={`/leads?from=${from}&to=${to}&camp=todas&agente=sin`} />
      </section>

      <Card flush title={`Por agente · ${fmtInt(agents.length)}`}
        subtitle="Pulsa un agente para ver su detalle (campaña por campaña, sus leads y sus pagos) en Presupuesto por agente.">
        {rows.length === 0 && noLeads.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">Sin leads asignados ni pagos en este rango.</p> : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-y border-line bg-surface-2/60 text-xs text-ink-3">
                <tr>
                  <th className="px-5 py-2 text-left font-medium">Agente</th>
                  <th className={th}>Leads asignados</th>
                  <th className={th}>CPL promedio</th>
                  <th className={th}>Consumido</th>
                  <th className={th}>Pagado</th>
                  <th className="px-5 py-2 text-right font-medium">Le queda</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {agents.map((r) => (
                  <tr key={r.agentId}>
                    <td className="px-5 py-2 text-left">
                      <Link href={`/reportes?${new URLSearchParams({ from, to, agente: r.agentId!, ...(lineaSel ? { linea: lineaSel } : {}) })}`}
                        className="font-medium text-ink hover:text-accent">{agentLabel(names.get(r.agentId!), r.agentId)}</Link>
                    </td>
                    <td className={`${td} text-ink-2`}>{fmtInt(r.leads)}</td>
                    <td className={`${td} text-ink-2`}>{fmtMoney(r.avgCpl)}</td>
                    <td className={`${td} font-medium text-ink`}>{fmtMoney(r.consumed)}</td>
                    <td className={`${td} text-ink-2`}>{r.paid > 0 ? fmtMoney(r.paid) : <span className="text-ink-3">sin pagos</span>}</td>
                    <td className="px-5 py-2 text-right tabular-nums">
                      {r.remaining === null ? <span className="text-ink-3">—</span>
                        : r.remaining < 0 ? <span className="font-medium text-critical">se pasó por {fmtMoney(-r.remaining)}</span>
                        : <span className="text-ink">{fmtMoney(r.remaining)}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-line bg-surface-2/40 font-semibold">
                <tr>
                  <td className="px-5 py-2 text-left text-ink">Total</td>
                  <td className={td}>{fmtInt(tot.leads)}</td>
                  <td className={`${td} text-ink-2`}>{fmtMoney(tot.leads > 0 ? tot.consumed / tot.leads : null)}</td>
                  <td className={td}>{fmtMoney(tot.consumed)}</td>
                  <td className={td}>{fmtMoney(tot.paid)}</td>
                  <td className="px-5 py-2" />
                </tr>
                {unassigned && unassigned.leads > 0 && (
                  <tr className="font-normal text-ink-3">
                    <td className="px-5 py-2 text-left">Sin agente asignado — no se cobra a nadie</td>
                    <td className={td}>{fmtInt(unassigned.leads)}</td>
                    <td className={td}>{fmtMoney(unassigned.avgCpl)}</td>
                    <td className={td}>{fmtMoney(unassigned.consumed)}</td>
                    <td className={td} />
                    <td className="px-5 py-2" />
                  </tr>
                )}
                {noLeadSpend > 0 && (
                  <tr className="font-normal text-ink-3">
                    <td className="px-5 py-2 text-left">
                      <a href="#campanas-sin-leads" className="hover:text-accent">Campañas sin leads ({fmtInt(noLeads.length)}) — no se cobra a nadie</a>
                    </td>
                    <td className={td}>0</td>
                    <td className={td}>—</td>
                    <td className={td}>{fmtMoney(noLeadSpend)}</td>
                    <td className={td} />
                    <td className="px-5 py-2" />
                  </tr>
                )}
                <tr className="border-t border-line">
                  <td className="px-5 py-2 text-left text-ink">Gasto total en Meta</td>
                  <td className={td}>{fmtInt(tot.leads + (unassigned?.leads ?? 0))}</td>
                  <td className={td} />
                  <td className={`${td} text-ink`}>{fmtMoney(totalSpend)}</td>
                  <td className={td} />
                  <td className="px-5 py-2" />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Card>

      {noLeads.length > 0 && (
        <Card id="campanas-sin-leads" flush title={`Campañas que gastaron sin traer leads · ${fmtMoney(noLeadSpend)}`}
          subtitle="Gastaron en Meta en estas fechas pero ningún lead llegó al CRM, así que ese gasto no se le cobra a ningún agente. Se muestra para que el total cuadre con lo gastado en Meta.">
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-y border-line bg-surface-2/60 text-xs text-ink-3">
                <tr>
                  <th className="px-5 py-2 text-left font-medium">Campaña</th>
                  <th className="px-5 py-2 text-right font-medium">Gasto en Meta</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {noLeads.map((c) => (
                  <tr key={c.campaignId}>
                    <td className="px-5 py-2 text-left text-ink">{c.campaignName}</td>
                    <td className="px-5 py-2 text-right tabular-nums text-ink">{fmtMoney(c.spend)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

import Link from "next/link";
import { accesoA } from "@cuentas/roles";
import { Card, ErrorNote, Kpi, NoAccessNote, PageHeader } from "@visual/componentes/ui";
import { fmtInt, fmtMoney, fmtPct } from "@base/util/format";
import { logError } from "@base/conexiones/log";
import { getAgentSpend } from "@base/datos/agent-spend";
import { getCampaignOptions, campQuery, resolveCampaignScope, resolveRange } from "@base/datos/metrics";

export const dynamic = "force-dynamic";
export const metadata = { title: "Gasto por agente · Right Works" };

type SearchParams = Promise<{ from?: string; to?: string; camp?: string }>;

const per = (spend: number, n: number) => (n > 0 ? spend / n : null);
const th = "px-3 py-2 text-right font-medium";
const td = "px-3 py-2 text-right";

export default async function GastosPage({ searchParams }: { searchParams: SearchParams }) {
  if (!(await accesoA("gastos"))) return <NoAccessNote what="Gasto por agente" />;
  const params = await searchParams;
  const { from, to } = await resolveRange(params.from, params.to);
  const scope = await resolveCampaignScope(params.camp);
  const qs = `from=${from}&to=${to}${campQuery(scope)}`;

  try {
    const [r, options] = await Promise.all([getAgentSpend(from, to, scope.ids), getCampaignOptions(from, to, null)]);
    const assigned = r.totalSpend - r.unassignedSpend - r.noLeadSpend;
    return (
      <div className="space-y-5">
        <PageHeader title="Gasto por agente" from={from} to={to} path="/gastos" scope={scope} options={options}
          description="Inversión en anuncios que le corresponde a cada agente por los leads que recibió" />

        <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Kpi label="Inversión total" value={fmtMoney(r.totalSpend)} hint={`${fmtInt(r.totalLeads)} leads en el rango`} accent />
          <Kpi label="Cargada a agentes" value={fmtMoney(assigned)} hint={fmtPct(r.totalSpend > 0 ? assigned / r.totalSpend : null) + " de la inversión"} />
          <Kpi label="Leads sin agente" value={fmtMoney(r.unassignedSpend)} critical={r.unassignedSpend > 0}
            hint={r.unassignedSpend > 0 ? "Inversión en leads que nadie tiene asignados" : "Todos los leads tienen agente"} href={`/leads?${qs}&agente=sin`} />
          <Kpi label="Anuncios sin leads" value={fmtMoney(r.noLeadSpend)} hint="Gastaron y no trajeron leads: no es de ningún agente" />
        </section>

        <Card flush title={`Por agente · ${fmtInt(r.agents.length)}`}
          subtitle="La inversión de cada anuncio se reparte en partes iguales entre los leads que trajo, y cada parte va al agente que tiene ese lead. Pulsa los leads de un agente para verlos.">
          {r.agents.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">Sin leads en este rango.</p> : (
            <div className="relative overflow-x-auto">
              <table className="w-full text-sm tabular-nums">
                <thead className="border-y border-line bg-surface-2/60 text-xs text-ink-3">
                  <tr>
                    <th className="px-5 py-2 text-left font-medium">Agente</th>
                    <th className={th}>Leads</th>
                    <th className={th}>Inversión</th>
                    <th className={th}>% del total</th>
                    <th className={th}>Costo por lead</th>
                    <th className={th}>Contactados</th>
                    <th className={th}>Citas</th>
                    <th className={th}>Costo por cita</th>
                    <th className={th}>Ganados</th>
                    <th className="px-5 py-2 text-right font-medium">Costo por ganado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {r.agents.map((a) => (
                    <tr key={a.agentId ?? "sin"}>
                      <td className={`whitespace-nowrap px-5 py-2 text-left font-medium ${a.agentId ? "text-ink" : "text-critical"}`}>{a.agentName}</td>
                      <td className={td}>
                        <Link href={`/leads?${qs}&agente=${a.agentId ?? "sin"}`} className="text-accent hover:underline">{fmtInt(a.leads)}</Link>
                      </td>
                      <td className={`${td} font-medium text-ink`}>{fmtMoney(a.spend)}</td>
                      <td className={`${td} text-ink-2`}>{fmtPct(r.totalSpend > 0 ? a.spend / r.totalSpend : null)}</td>
                      <td className={`${td} text-ink-2`}>{fmtMoney(per(a.spend, a.leads))}</td>
                      <td className={`${td} text-ink-2`}>{fmtInt(a.contacted)} · {fmtPct(a.leads > 0 ? a.contacted / a.leads : null)}</td>
                      <td className={`${td} text-ink-2`}>{fmtInt(a.appointments)}</td>
                      <td className={`${td} text-ink-2`}>{fmtMoney(per(a.spend, a.appointments))}</td>
                      <td className={`${td} text-ink-2`}>{fmtInt(a.won)}</td>
                      <td className="px-5 py-2 text-right text-ink-2">{fmtMoney(per(a.spend, a.won))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    );
  } catch (error) {
    logError("dashboard.gastos", error, { from, to, camps: scope.ids });
    return <><PageHeader title="Gasto por agente" from={from} to={to} path="/gastos" scope={scope} /><ErrorNote scope="dashboard.gastos" what="el gasto por agente" /></>;
  }
}

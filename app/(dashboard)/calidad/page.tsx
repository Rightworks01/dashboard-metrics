import { accesoA } from "@cuentas/roles";
import Link from "next/link";
import { Card, ErrorNote, Kpi, NoAccessNote, PageHeader } from "@visual/componentes/ui";
import { agentScope } from "@cuentas/auth";
import { fmtInt, fmtMoney, fmtPct } from "@base/util/format";
import { getSpendCheck } from "@base/datos/spend-check";
import { LocalTime } from "@visual/componentes/local-time";
import { getLeads } from "@base/datos/leads";
import { logError } from "@base/conexiones/log";
import { AdLabel, TopAds } from "@visual/componentes/ad-quality";
import { getAdCatalog, getEstimatedCampaignIds, getCampaignOptions, getCampaigns, getRollup, campQuery, resolveCampaignScope, resolveRange } from "@base/datos/metrics";

export const dynamic = "force-dynamic";
export const metadata = { title: "Calidad de datos · Right Works" };

type SearchParams = Promise<{ from?: string; to?: string; camp?: string }>;

const DAY = 86_400_000;
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

export default async function CalidadPage({ searchParams }: { searchParams: SearchParams }) {
  const scopeAgent = await agentScope(); // Capa 3: null = la cuenta ve todo
  if (!(await accesoA("calidad"))) return <NoAccessNote what="Calidad de datos" />;
  const params = await searchParams;
  const { from, to } = await resolveRange(params.from, params.to);
  const scope = await resolveCampaignScope(params.camp);
  const camps = scope.ids;
  const qs = `from=${from}&to=${to}${campQuery(scope)}`;

  try {
    const [leads, ads, catalog, options, adCatalog, estimatedCampaigns, spendCheck] = await Promise.all([
      getLeads({ from, to, campaigns: camps, filter: "todos" }),
      getRollup(from, to, "ad", camps),
      getCampaigns(),
      getCampaignOptions(from, to, scopeAgent),
      getAdCatalog(),
      getEstimatedCampaignIds(),
      getSpendCheck(),
    ]);
    const now = Date.now();
    const noState = leads.filter((l) => !l.state_code);
    const noAgent = leads.filter((l) => !l.assigned_to);
    const stale = leads.filter((l) => !l.first_human_at && now - Date.parse(l.created_at) > DAY);
    const metaLeads = ads.reduce((s, a) => s + a.leads_reported, 0);
    const ghlLeads = ads.reduce((s, a) => s + a.leads_ghl, 0);
    const campaignName = new Map(catalog.map((c) => [c.id, c.name]));

    // Leads sin estado reconocible, por campaña (p. ej. un formulario que guarda el estado en otro campo)
    const byCampaign = new Map<string, { name: string; leads: number; noState: number }>();
    for (const l of leads) {
      const key = l.campaign_id ?? "";
      const row = byCampaign.get(key) ?? { name: l.campaign_name ?? (key ? `Campaña ${key}` : "Sin campaña"), leads: 0, noState: 0 };
      row.leads++;
      if (!l.state_code) row.noState++;
      byCampaign.set(key, row);
    }
    const campaignsWithGaps = [...byCampaign.values()].filter((c) => c.noState > 0).sort((a, b) => b.noState - a.noState);
    // Campañas de landing (misma regla que `infer_landing_attribution`): la landing no manda el anuncio, así que el
    // reparto de sus leads entre anuncios es ESTIMADO. Su diferencia Meta vs GHL solo es fiable por campaña.
    const isLanding = (campaignId: string | null) => /website|landing/i.test(campaignName.get(campaignId ?? "") ?? "");
    const byCampaignGap = new Map<string, { id: string; name: string; meta: number; ghl: number; landing: boolean }>();
    for (const a of ads) {
      const id = a.campaign_id ?? "";
      const c = byCampaignGap.get(id) ?? { id, name: campaignName.get(id) ?? (id ? `Campaña ${id}` : "Sin campaña"), meta: 0, ghl: 0, landing: isLanding(a.campaign_id) };
      c.meta += a.leads_reported;
      c.ghl += a.leads_ghl;
      byCampaignGap.set(id, c);
    }
    const campaignGaps = [...byCampaignGap.values()].filter((c) => c.meta > 0 || c.ghl > 0)
      .map((c) => ({ ...c, gap: c.meta - c.ghl })).sort((a, b) => b.gap - a.gap);
    // Estimado = la campaña tiene leads cuyo anuncio no se pudo fijar con exactitud (ni por GHL ni por la nota de la landing)
    const isEstimated = (campaignId: string | null) => !!campaignId && estimatedCampaigns.has(campaignId);
    const hasEstimated = ads.some((a) => isEstimated(a.campaign_id) && (a.leads_reported > 0 || a.leads_ghl > 0));
    const adGaps = ads
      .map((a) => ({ ...a, gap: a.leads_reported - a.leads_ghl, estimated: isEstimated(a.campaign_id) }))
      .filter((a) => a.leads_reported > 0 || a.leads_ghl > 0)
      .sort((a, b) => (b.estimated ? 0 : b.gap) - (a.estimated ? 0 : a.gap) || b.leads_ghl - a.leads_ghl);

    return (
      <div className="space-y-5">
        <PageHeader title="Calidad de datos" from={from} to={to} path="/calidad" scope={scope} options={options}
          description="Fugas que distorsionan las métricas y calidad de los leads por video" />

        <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Kpi label="Leads Meta → GHL" value={fmtPct(ratio(ghlLeads, metaLeads))}
            hint={`${fmtInt(ghlLeads)} de ${fmtInt(metaLeads)} que reporta Meta`} accent />
          <Kpi label="Sin contacto humano > 24 h" value={fmtInt(stale.length)} hint="Lead pagado sin atender"
            href={`/leads?${qs}&etapa=sin_contacto`} />
          <Kpi label="Sin estado reconocible" value={fmtInt(noState.length)} hint={`${fmtPct(ratio(noState.length, leads.length))} de los leads`} />
          <Kpi label="Sin agente asignado" value={fmtInt(noAgent.length)} hint={`${fmtPct(ratio(noAgent.length, leads.length))} de los leads`} />
        </section>

        <Card title="Gasto: dashboard vs. Meta" flush={!!spendCheck?.mismatches.length}
          subtitle="Cada noche se compara el gasto total de cada campaña en Meta con lo que tiene el dashboard; si no cuadra, se vuelve a descargar esa campaña completa.">
          {!spendCheck ? (
            <p className="text-sm text-ink-3">Todavía no se ha hecho ningún cuadre (se hace esta noche o al pulsar «Sincronizar Meta» como admin).</p>
          ) : spendCheck.mismatches.length === 0 ? (
            <p className="text-sm text-ink-2">✓ El gasto de todas las campañas cuadra con Meta. Último cuadre: <LocalTime iso={spendCheck.checked_at} />.</p>
          ) : (
            <div className="relative overflow-x-auto">
              <p className="mx-5 mb-2 text-xs text-ink-3">Último cuadre: <LocalTime iso={spendCheck.checked_at} />.</p>
              <p className="mx-5 mb-3 rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning-ink">
                {spendCheck.mismatches.length === 1 ? "1 campaña no cuadra" : `${spendCheck.mismatches.length} campañas no cuadran`} con
                Meta aun después de volver a descargarla. Si una campaña sigue encendida, puede ser solo el gasto de las últimas horas.
              </p>
              <table className="w-full text-right text-sm tabular-nums">
                <thead className="border-y border-line bg-surface-2/60 text-xs text-ink-3">
                  <tr>
                    <th className="px-5 py-2.5 text-left font-medium">Campaña</th>
                    <th className="px-3 py-2.5 font-medium">Meta</th>
                    <th className="px-3 py-2.5 font-medium">Dashboard</th>
                    <th className="px-5 py-2.5 font-medium">Diferencia</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {spendCheck.mismatches.map((m) => (
                    <tr key={m.campaign_id}>
                      <td className="max-w-72 truncate px-5 py-2.5 text-left">{m.name ?? campaignName.get(m.campaign_id) ?? "Campaña sin nombre"}</td>
                      <td className="px-3 py-2.5">{fmtMoney(m.meta)}</td>
                      <td className="px-3 py-2.5">{fmtMoney(m.dashboard)}</td>
                      <td className="px-5 py-2.5 font-medium">{fmtMoney(m.diff)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card title="Qué videos traen a los leads que responden"
          subtitle="Cruce entre el CRM y Meta: de qué anuncio vino cada lead que respondió o agendó cita.">
          <TopAds ads={ads} catalog={adCatalog} campaignName={campaignName} />
        </Card>

        <section className="grid gap-5 xl:grid-cols-2">
          <Card title="Meta reporta vs. llegan a GHL, por campaña" flush
            subtitle="La diferencia fiable. Leads que Meta cuenta y no crearon un contacto nuevo en GHL.">
            {campaignGaps.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">Sin campañas con leads en este rango.</p> : (
              <div className="relative overflow-x-auto">
                <table className="w-full text-right text-sm tabular-nums">
                  <thead className="border-y border-line bg-surface-2/60 text-xs text-ink-3">
                    <tr>
                      <th className="px-5 py-2.5 text-left font-medium">Campaña</th>
                      <th className="px-3 py-2.5 font-medium">Meta</th>
                      <th className="px-3 py-2.5 font-medium">GHL</th>
                      <th className="px-5 py-2.5 font-medium">Diferencia</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {campaignGaps.map((c) => (
                      <tr key={c.id}>
                        <td className="max-w-72 px-5 py-2.5 text-left">
                          <span className="block truncate text-ink" title={c.name}>{c.name}</span>
                          {c.landing && <span className="text-xs text-ink-3">Landing</span>}
                        </td>
                        <td className="px-3 py-2.5">{fmtInt(c.meta)}</td>
                        <td className="px-3 py-2.5">
                          {c.ghl > 0 && c.id ? <Link href={`/leads?from=${from}&to=${to}&camp=${c.id}`} className="text-accent hover:underline">{fmtInt(c.ghl)}</Link> : fmtInt(c.ghl)}
                        </td>
                        <td className={`px-5 py-2.5 font-medium ${c.gap > 0 ? "text-critical" : "text-ink-2"}`}>
                          {c.gap > 0 ? `−${fmtInt(c.gap)}` : c.gap < 0 ? `+${fmtInt(-c.gap)}` : "0"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="border-t border-line px-5 py-2 text-xs text-ink-3">
                  En campañas de landing, lo que falta suele ser gente que ya existía en GHL (mismo teléfono o correo: no se crea un contacto
                  nuevo) o que Meta contó aunque no terminó el formulario.
                </p>
              </div>
            )}
          </Card>

          <Card title="Leads sin estado, por campaña" flush
            subtitle="Si una campaña tiene casi todos sus leads sin estado, el formulario guarda el estado en un campo que no se está leyendo.">
            {campaignsWithGaps.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">Todos los leads tienen estado.</p> : (
              <div className="relative overflow-x-auto">
                <table className="w-full text-right text-sm tabular-nums">
                  <thead className="border-y border-line bg-surface-2/60 text-xs text-ink-3">
                    <tr>
                      <th className="px-5 py-2.5 text-left font-medium">Campaña</th>
                      <th className="px-3 py-2.5 font-medium">Leads</th>
                      <th className="px-5 py-2.5 font-medium">Sin estado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {campaignsWithGaps.map((c) => (
                      <tr key={c.name}>
                        <td className="max-w-72 truncate px-5 py-2.5 text-left text-ink" title={c.name}>{c.name}</td>
                        <td className="px-3 py-2.5">{fmtInt(c.leads)}</td>
                        <td className="px-5 py-2.5 font-medium text-critical">
                          {fmtInt(c.noState)} <span className="text-xs font-normal text-ink-3">{fmtPct(ratio(c.noState, c.leads))}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </section>

        <Card title="Por anuncio: lo que reporta Meta y lo que pasó en el CRM" flush
          subtitle="Diferencia = leads que Meta cobra y no aparecen en GHL con ese anuncio. A la derecha, qué hicieron los que sí llegaron.">
          {adGaps.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">Sin anuncios con leads en este rango.</p> : (
            <div className="relative overflow-x-auto">
              <table className="w-full text-right text-sm tabular-nums">
                <thead className="bg-surface-2/60 text-xs text-ink-3">
                  <tr className="border-t border-line text-[11px] uppercase tracking-wide">
                    <th />
                    <th colSpan={3} className="border-l border-line px-3 py-2 text-center font-medium">¿Llegaron los leads?</th>
                    <th colSpan={4} className="border-l border-line px-3 py-2 text-center font-medium">¿Qué hicieron en el CRM?</th>
                  </tr>
                  <tr className="border-y border-line">
                    <th className="px-5 py-2.5 text-left font-medium">Anuncio</th>
                    <th className="border-l border-line px-3 py-2.5 font-medium">Meta</th>
                    <th className="px-3 py-2.5 font-medium">GHL</th>
                    <th className="px-3 py-2.5 font-medium">Diferencia</th>
                    <th className="border-l border-line px-3 py-2.5 font-medium">Respondieron</th>
                    <th className="px-3 py-2.5 font-medium">% respuesta</th>
                    <th className="px-3 py-2.5 font-medium">Con cita</th>
                    <th className="px-5 py-2.5 font-medium">% cita</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {adGaps.map((a) => {
                    const adHref = (etapa?: string) => `/leads?${qs}&anuncio=${a.key}${etapa ? `&etapa=${etapa}` : ""}`;
                    const approx = a.estimated ? <span className="mr-0.5 text-ink-3" title="Estimado: la landing no manda el anuncio">≈</span> : null;
                    const num = (n: number, etapa?: string) => (n > 0 ? <>{approx}<Link href={adHref(etapa)} className="text-accent hover:underline">{fmtInt(n)}</Link></> : "0");
                    return (
                      <tr key={a.key}>
                        <td className="max-w-80 px-5 py-2.5 text-left">
                          <AdLabel id={a.key} info={adCatalog.get(a.key)} campaign={campaignName.get(a.campaign_id ?? "")} />
                        </td>
                        <td className="border-l border-line px-3 py-2.5">{fmtInt(a.leads_reported)}</td>
                        <td className="px-3 py-2.5">{num(a.leads_ghl)}</td>
                        {a.estimated
                          ? <td className="px-3 py-2.5 text-xs text-ink-3" title="El reparto entre anuncios es estimado: mira la diferencia de la campaña arriba">ver campaña</td>
                          : (
                            <td className={`px-3 py-2.5 font-medium ${a.gap > 0 ? "text-critical" : "text-ink-2"}`}>
                              {a.gap > 0 ? `−${fmtInt(a.gap)}` : a.gap < 0 ? `+${fmtInt(-a.gap)}` : "0"}
                            </td>
                          )}
                        <td className="border-l border-line px-3 py-2.5">{num(a.leads_responded, "respondio")}</td>
                        <td className="px-3 py-2.5 font-medium text-ink">{fmtPct(ratio(a.leads_responded, a.leads_ghl))}</td>
                        <td className="px-3 py-2.5">{num(a.opps_appointment, "cita")}</td>
                        <td className="px-5 py-2.5 text-ink-2">{fmtPct(ratio(a.opps_appointment, a.leads_ghl))}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="border-t border-line px-5 py-2 text-xs text-ink-3">
                Los números en azul llevan a la lista de esos leads. Más en GHL que en Meta (+) suele ser Meta corrigiendo cifras o leads
                atribuidos a un día distinto.{hasEstimated && " ≈ = campaña con leads de landing cuyo anuncio no se pudo identificar: el reparto entre sus anuncios es estimado; su diferencia real está en la tabla por campaña."}
              </p>
            </div>
          )}
        </Card>
      </div>
    );
  } catch (error) {
    logError("dashboard.calidad", error, { from, to, camps });
    return (
      <>
        <PageHeader title="Calidad de datos" from={from} to={to} path="/calidad" scope={scope} />
        <ErrorNote scope="dashboard.calidad" what="los datos de calidad" />
      </>
    );
  }
}

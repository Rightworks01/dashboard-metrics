import { agentScope } from "@cuentas/auth";
import { TopStates } from "@visual/componentes/top-states";
import { UsMap } from "@visual/componentes/us-map";
import { Card, ErrorNote, Kpi, PageHeader } from "@visual/componentes/ui";
import { CountBars, FOLLOWUP_LEGEND, LeadAnswersTable, QuestionCards, type LeadAnswerRow } from "@visual/componentes/audience-answers";
import { fmtDuration, fmtInt, fmtPct } from "@base/util/format";
import { getLeads } from "@base/datos/leads";
import { formLabel, formStats, getLeadAnswers } from "@base/datos/lead-fields";
import { firstContactMs } from "@base/util/leads-util";
import { logError } from "@base/conexiones/log";
import { getCampaignOptions, getLeadsByState, campQuery, resolveCampaignScope, resolveRange } from "@base/datos/metrics";

export const dynamic = "force-dynamic";
export const metadata = { title: "Audiencia · Right Works" };

type SearchParams = Promise<{ from?: string; to?: string; camp?: string }>;

export default async function AudienciaPage({ searchParams }: { searchParams: SearchParams }) {
  const scopeAgent = await agentScope(); // Capa 3: null = la cuenta ve todo
  const params = await searchParams;
  const { from, to } = await resolveRange(params.from, params.to);
  const scope = await resolveCampaignScope(params.camp);
  const camps = scope.ids;

  try {
    const [geo, options, leads] = await Promise.all([
      getLeadsByState(from, to, camps), getCampaignOptions(from, to, scopeAgent),
      getLeads({ from, to, campaigns: camps, filter: "todos" }),
    ]);
    const answers = await getLeadAnswers(leads.map((l) => l.id));
    const forms = formStats(answers);
    const range = `from=${from}&to=${to}${campQuery(scope)}`;

    // Contactabilidad y etapa actual de los mismos leads
    const total = leads.length;
    const delays = leads.map(firstContactMs).filter((d): d is number => d != null).sort((a, b) => a - b);
    const contacted = delays.length;
    const responded = leads.filter((l) => l.responded).length;
    const median = delays.length ? delays[Math.floor(delays.length / 2)] : null;
    const stageCounts = new Map<string, number>();
    for (const l of leads) stageCounts.set(l.stage ?? "Sin oportunidad", (stageCounts.get(l.stage ?? "Sin oportunidad") ?? 0) + 1);
    const stages = [...stageCounts.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);

    const ROWS = 200;
    const rows: LeadAnswerRow[] = leads.slice(0, ROWS).map((l) => ({
      id: l.id, name: l.name, href: `/leads?${range}&lead=${l.id}`, campaign: l.campaign_name, stage: l.stage,
      firstContactMs: firstContactMs(l), responded: l.responded, hasCita: l.has_cita, won: l.opp_status === "won",
      source: formLabel(answers.get(l.id)?.form ?? null), answers: answers.get(l.id)?.answers ?? [],
    }));
    const header = <PageHeader title="Audiencia" from={from} to={to} path="/audiencia" scope={scope} options={options} />;
    return (
      <div className="space-y-5">
        {header}
        <section className="grid gap-5 xl:grid-cols-5">
          <Card title="Leads por estado" className="xl:col-span-3"
            subtitle="Leads atribuidos a Meta según el campo «Estado» del contacto en GHL (o «state» si está vacío).">
            <UsMap states={geo.states} />
            {geo.unmatched > 0 && (
              <p className="mt-2 text-xs text-ink-3">
                {fmtInt(geo.unmatched)} leads sin estado reconocible
                {geo.unmatchedSamples.length > 0 && ` (p. ej. ${geo.unmatchedSamples.join(", ")})`}.
              </p>
            )}
          </Card>
          <Card title="Por estado" flush className="xl:col-span-2" subtitle="Pulsa un estado para ver sus leads.">
            <TopStates states={geo.states}
              leadsHref={(code) => `/leads?from=${from}&to=${to}${campQuery(scope)}&estado=${code}`} />
          </Card>
        </section>

        <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Kpi label="Contactados por una persona" value={fmtPct(total > 0 ? contacted / total : null)}
            hint={`${fmtInt(contacted)} de ${fmtInt(total)} leads`} href={`/leads?${range}&etapa=contactado`} />
          <Kpi label="Sin contacto humano" value={fmtInt(total - contacted)} critical={total - contacted > 0}
            hint={total - contacted > 0 ? "Nadie les ha escrito ni llamado" : "Todos fueron contactados"} href={`/leads?${range}&etapa=sin_contacto`} />
          <Kpi label="Respondieron" value={fmtPct(total > 0 ? responded / total : null)}
            hint={`${fmtInt(responded)} de ${fmtInt(total)} leads`} href={`/leads?${range}&etapa=respondio`} />
          <Kpi label="1er contacto (mediana)" value={median != null ? fmtDuration(median) : "—"} hint="Desde que entra el lead" accent />
        </section>

        <section className="grid gap-5 xl:grid-cols-5">
          <Card title="Etapa actual de los leads" className="xl:col-span-2" subtitle="Etapa de su oportunidad en GHL en este momento.">
            <CountBars rows={stages} total={total} empty="Sin leads en este rango." />
          </Card>
          <Card title="Qué respondieron en el formulario" className="xl:col-span-3"
            subtitle="Solo los campos del formulario que llenó cada lead, separados por formulario (Facebook o survey de la landing).">
            <QuestionCards forms={forms} />
          </Card>
        </section>

        <Card flush title={`Lead por lead · ${fmtInt(total)}`} id="leads"
          subtitle={`Quién es, en qué etapa está y cómo ha sido su seguimiento.${total > ROWS ? ` Se muestran los ${ROWS} más recientes; acorta el rango para ver el resto.` : ""} Pulsa el nombre para abrir su historial. ${FOLLOWUP_LEGEND}`}>
          <LeadAnswersTable rows={rows} />
        </Card>
      </div>
    );
  } catch (error) {
    logError("dashboard.audiencia", error, { from, to, camps });
    return <><PageHeader title="Audiencia" from={from} to={to} path="/audiencia" scope={scope} /><ErrorNote scope="dashboard.audiencia" what="los datos de audiencia" /></>;
  }
}

import Link from "next/link";
import { after } from "next/server";
import { Card, ErrorNote, Kpi } from "@visual/componentes/ui";
import { ReportTabs } from "@visual/componentes/report-tabs";
import { AutoSubmitSelect } from "@visual/componentes/auto-submit-select";
import { LiveBadge } from "@visual/componentes/live-badge";
import { LocalTime } from "@visual/componentes/local-time";
import { PrintButton } from "@base/acciones/report-actions";
import { DeletePaymentButton, PaymentUploader, type PaymentActions } from "@base/acciones/payment-uploader";
import { buildAgentBudget, getCampaignsWithoutLeads, parseBudget, summarize, type AgentBudget, type BudgetLine, type NoLeadSpend } from "@base/datos/agent-budget";
import { listPayments, type Payment } from "@base/datos/payments";
import { getLiveCpl, type Freshness } from "@base/datos/live";
import { getCrmUsers } from "@base/datos/crm-users";
import { getCampaignOptions, rangePresets, resolveRange } from "@base/datos/metrics";
import { getFixedLines } from "@base/datos/campaign-lines";
import { refreshMetaSpendIfStale } from "@base/conexiones/meta/live";
import { logError } from "@base/conexiones/log";
import { agentLabel } from "@base/util/agente";
import { fmtDay, fmtInt, fmtMoney, fmtPct } from "@base/util/format";
import { LINEA_ORDER, LINEAS, parseLinea, resolveLine, type Linea } from "@base/util/lineas";
import { viewerToday } from "@base/util/viewer-zone";

// Pantalla de consumo de presupuesto de UN agente. La usan:
//   · «Mi consumo» (/mi-consumo, mode "agente"): siempre su propio agente; nunca ve el gasto de Meta ni el total de
//     leads de cada campaña (la función SQL ni siquiera se los devuelve) ni las casillas de admin.
//   · Reportes → «Presupuesto por agente» (/reportes, mode "admin"): el admin elige el agente y puede ocultar
//     columnas para mandarle el PDF.
// Regla del consumo (migración `agent_consumption`): solo los leads de Meta asignados en el CRM al agente, cada uno
// al CPL real de su campaña en el mismo rango. Todo viaja en la URL (formulario GET):
//   from, to, agente (admin), presupuesto, ocultar=gasto|leads (admin), campana (lista de leads), linea=<línea>|sin.

export type BudgetParams = Record<string, string | string[] | undefined>;
type LineaSel = Linea | "sin" | null;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const many = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []);
const isId = (v?: string) => (v && /^[\w-]{1,64}$/.test(v) ? v : undefined);
const input = "w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-ink shadow-sm outline-none focus:border-accent";
const th = "px-3 py-2 text-right font-medium";
const td = "px-3 py-2 text-right tabular-nums";

export async function BudgetScreen({ params, mode, ownAgentId, paymentActions }: {
  params: BudgetParams; mode: "admin" | "agente"; ownAgentId: string | null; paymentActions: PaymentActions;
}) {
  const admin = mode === "admin";
  const path = admin ? "/reportes" : "/mi-consumo";
  const { from, to } = await resolveRange(one(params.from), one(params.to));
  const today = await viewerToday();
  const agentId = admin ? isId(one(params.agente)) ?? null : ownAgentId;
  const typedBudget = parseBudget(one(params.presupuesto));
  const hide = new Set(admin ? many(params.ocultar).filter((h) => h === "gasto" || h === "leads") : ["gasto", "leads"]);
  const campana = isId(one(params.campana));
  const rawLinea = one(params.linea);
  const lineaSel: LineaSel = rawLinea === "sin" ? "sin" : parseLinea(rawLinea);

  // URL de esta pantalla cambiando algunos parámetros (null = quitarlo)
  const href = (over: Record<string, string | null>) => {
    const q = new URLSearchParams({ from, to });
    const cur: Record<string, string | undefined> = {
      agente: admin ? agentId ?? undefined : undefined, presupuesto: one(params.presupuesto) || undefined,
      campana, linea: lineaSel ?? undefined,
    };
    for (const [k, v] of Object.entries({ ...cur, ...over })) if (v) q.set(k, v);
    for (const h of hide) if (admin && !("ocultar" in over)) q.append("ocultar", h);
    return `${path}?${q.toString()}`;
  };

  after(refreshMetaSpendIfStale); // si el gasto de Meta guardado es viejo, se renueva en segundo plano

  let users: { id: string; name: string }[] = [];
  let payments: Payment[] = [];
  let freshness: Freshness = { spendSyncedAt: null, lastLeadAt: null };
  let result: AgentBudget | null = null;
  let activeCpl: { id: string; name: string; cpl: number | null }[] = [];
  let noLeads: NoLeadSpend[] = []; // solo admins: campañas que gastaron sin traer leads (no se cobran a nadie)
  let fixedLines = new Map<string, Linea>();
  try {
    [users, fixedLines] = await Promise.all([getCrmUsers(), getFixedLines()]);
    if (agentId) {
      const live = await Promise.all([listPayments(agentId), getLiveCpl(from, to, [])]);
      payments = live[0];
      freshness = live[1].freshness;
    }
  } catch (error) {
    logError("consumo.load", error, { mode, agentId });
    return <ErrorNote scope="consumo.load" what="los datos del consumo" />;
  }
  const withAmount = payments.filter((p) => p.amount !== null);
  const paidTotal = withAmount.reduce((s, p) => s + (p.amount ?? 0), 0);
  // El monto escrito igual a la suma de los pagos cuenta como "lo pagado" (el campo viene lleno con ese total)
  const manual = typedBudget !== null && !(withAmount.length > 0 && Math.abs(typedBudget - paidTotal) < 0.005);
  const budget = typedBudget ?? (paidTotal > 0 ? paidTotal : null);

  if (agentId) {
    try {
      result = await buildAgentBudget(from, to, agentId, budget);
      // Solo en la vista de admin (nunca en «Mi consumo») y si no ocultó el gasto de Meta para mandarle el PDF al agente.
      if (admin && !hide.has("gasto")) {
        const lineKeep = lineaSel
          ? (id: string, name: string | null) => {
            const line = resolveLine(name, fixedLines.get(id)).line;
            return lineaSel === "sin" ? !line : line === lineaSel;
          }
          : null;
        noLeads = await getCampaignsWithoutLeads(from, to, lineKeep);
      }
      if (result.lines.length === 0) {
        const options = (await getCampaignOptions(from, to, admin ? null : agentId)).filter((o) => o.active);
        const live = await getLiveCpl(from, to, options.map((o) => o.id));
        activeCpl = options.map((o) => ({ id: o.id, name: o.name, cpl: live.cpl.get(o.id) ?? null }));
      }
    } catch (error) {
      logError("consumo.build", error, { mode, agentId, from, to });
      return <ErrorNote scope="consumo.build" what="el consumo" />;
    }
  }

  const agentName = agentId ? agentLabel(users.find((u) => u.id === agentId)?.name, agentId) : null;
  const firstName = agentName?.split(" ")[0] ?? "";
  const lineOf = (id: string, name: string | null) => resolveLine(name, fixedLines.get(id)).line;
  const lineLabel = lineaSel === "sin" ? "Sin línea" : lineaSel ? LINEAS[lineaSel].short : null;
  const you = !admin;

  // ── Formulario ──────────────────────────────────────────────────────────────────────────────
  const presets = rangePresets(today);
  const form = (
    <form method="get" action={path} className="card space-y-3 p-5 print:hidden">
      <div className={`grid gap-3 sm:grid-cols-2 ${admin ? "lg:grid-cols-[1.3fr_1fr_1fr_1fr_1fr_auto]" : "lg:grid-cols-[1fr_1fr_1fr_1fr_auto]"} lg:items-start`}>
        {admin && (
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-ink">Agente</span>
            <select name="agente" defaultValue={agentId ?? ""} className={input}>
              <option value="">Elige un agente…</option>
              {users.map((u) => <option key={u.id} value={u.id}>{agentLabel(u.name, u.id)}</option>)}
            </select>
          </label>
        )}
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-ink">{you ? "Tu presupuesto (lo pagado)" : "Presupuesto (lo pagado)"}</span>
          <input name="presupuesto" inputMode="decimal" placeholder="$0.00"
            defaultValue={typedBudget !== null ? String(typedBudget) : paidTotal > 0 ? paidTotal.toFixed(2) : ""} className={`${input} tabular-nums`} />
          <span className="mt-1 block text-xs text-ink-3">
            Sirve para ver {you ? "tu" : "su"} <strong>saldo restante</strong>.{" "}
            {withAmount.length > 0 && (manual
              ? <>Escrito a mano. {you ? "Tus" : "Sus"} pagos registrados suman {fmtMoney(paidTotal)}:{" "}
                  <Link href={href({ presupuesto: null })} className="font-medium text-accent hover:underline">usar ese total</Link></>
              : <>Se llena solo con la suma de {you ? "tus" : "sus"} {fmtInt(withAmount.length)} {withAmount.length === 1 ? "pago registrado" : "pagos registrados"} ({fmtMoney(paidTotal)}).</>)}
          </span>
        </label>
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
        <div className="flex items-end lg:pt-6">
          <button type="submit" className="w-full rounded-lg bg-ink px-4 py-1.5 text-sm font-medium text-plane hover:opacity-90">Calcular</button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-xs text-ink-3">Atajos:</span>
        {presets.map((p) => (
          <Link key={p.label} href={href({ from: p.from, to: p.to, campana: null })}
            className={`rounded-lg px-2.5 py-1 font-medium ${from === p.from && to === p.to ? "bg-accent text-white" : "text-ink-2 hover:bg-surface-2"}`}>
            {p.label}
          </Link>
        ))}
        {admin && (
          <span className="ml-auto flex flex-wrap items-center gap-3 text-xs text-ink-2">
            Ocultar en la vista y el PDF:
            <label className="inline-flex items-center gap-1"><input type="checkbox" name="ocultar" value="gasto" defaultChecked={hide.has("gasto")} /> Gasto en Meta</label>
            <label className="inline-flex items-center gap-1"><input type="checkbox" name="ocultar" value="leads" defaultChecked={hide.has("leads")} /> Leads de la campaña</label>
          </span>
        )}
      </div>
      <p className="text-xs text-ink-3">
        Cuenta solo los leads de Meta que el CRM {you ? "te asignó" : "le asignó al agente"}, cada uno al costo por lead (CPL) real de su campaña en
        estas mismas fechas: lo gastado en Meta en la campaña ÷ todos los leads de esa campaña que llegaron al CRM.
      </p>
      <div className="rounded-xl border border-warning-ink/30 bg-warning-soft px-4 py-3 text-sm text-ink">
        <p>
          <strong>Para saber cuánto {you ? "te" : "le"} queda, usa siempre UN solo rango:</strong> desde el día {you ? "de tu primer pago" : "de su primer pago"} hasta
          hoy. No sumes los resultados de dos filtros distintos: casi nunca da lo mismo.
        </p>
        <details className="mt-1.5">
          <summary className="cursor-pointer text-xs font-medium text-warning-ink">¿Por qué la suma de dos filtros da distinto? (explicado con manzanas)</summary>
          <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-xs text-ink-2">
            <li>«Desde» y «Hasta» incluyen el día completo: si filtras del 1 al 12 y luego del 12 al 25, el día 12 se cuenta dos veces.</li>
            <li>
              El CPL es el promedio de las fechas elegidas. Si las manzanas cuestan $10 la primera quincena y $12 la segunda, el mes
              completo las cuenta a unos $11; por quincenas, cada parte va a su precio. Por eso el total no cuadra aunque sean las mismas manzanas.
            </li>
          </ol>
          <p className="mt-2 text-xs text-ink-2"><strong>Qué hacer:</strong> elige el rango completo (desde {you ? "tu" : "su"} primer pago hasta hoy). Ese es el número que vale.</p>
        </details>
      </div>
    </form>
  );

  const head = (
    <header className="print:hidden">
      <h1 className="text-xl font-semibold tracking-tight text-ink">{admin ? "Reportes" : "Mi consumo"}</h1>
      <p className="mt-0.5 text-sm text-ink-3">
        {admin ? "Presupuesto y consumo de cada agente, por los leads de Meta que tiene asignados" : "Cuánto llevas consumido de tu presupuesto por los leads de Meta que te asignaron"}
      </p>
      {admin && <div className="mt-4"><ReportTabs active="presupuesto" query={`from=${from}&to=${to}`} /></div>}
    </header>
  );

  if (!agentId || !result || !agentName) {
    return (
      <div className="space-y-5">
        {head}
        {form}
        <p className="card p-5 text-sm text-ink-2">
          Elige un agente arriba y pulsa <strong>Calcular</strong>. Para ver a todos los agentes a la vez, abre{" "}
          <Link href={`/reportes/agentes?from=${from}&to=${to}`} className="font-medium text-accent hover:underline">Gasto por agente</Link>.
        </p>
      </div>
    );
  }

  // ── Vista: con una línea elegida, TODO es de esa línea ──────────────────────────────────────
  const r = result;
  const inLine = (l: BudgetLine) => (lineaSel === "sin" ? !lineOf(l.campaignId, l.campaignName) : lineOf(l.campaignId, l.campaignName) === lineaSel);
  const vLines = lineaSel ? r.lines.filter(inLine) : r.lines;
  const v = { lines: vLines, ...summarize(vLines, r.budget) };
  const byLine = [...LINEA_ORDER.map((l) => ({ key: l as Linea | "sin", label: LINEAS[l].short })), { key: "sin" as const, label: "Sin línea" }]
    .map((x) => {
      const ls = r.lines.filter((l) => (x.key === "sin" ? !lineOf(l.campaignId, l.campaignName) : lineOf(l.campaignId, l.campaignName) === x.key));
      return { ...x, consumed: ls.reduce((t, l) => t + l.consumed, 0), leads: ls.reduce((t, l) => t + l.agentLeads, 0) };
    })
    .filter((x) => x.leads > 0 || x.key === lineaSel);
  const showStrip = !!lineaSel || byLine.length > 1;
  const showSpend = !hide.has("gasto");
  const showTotal = !hide.has("leads");
  const consumedLabel = `Consumido por ${agentName}${lineLabel ? ` · ${lineLabel}` : ""}`;
  const pctUsed = r.budget && r.budget > 0 ? v.consumed / r.budget : null;
  const open = campana ? v.lines.find((l) => l.campaignId === campana) : undefined;
  const generatedAt = new Date().toISOString();

  return (
    <div className="space-y-5">
      {head}
      {form}

      {/* Encabezado del reporte (también en el PDF) */}
      <section className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-ink-3">{admin ? "Presupuesto por agente" : "Reporte de consumo · Right Works"}</p>
          <h2 className="text-2xl font-semibold tracking-tight text-ink">{agentName}</h2>
          <p className="mt-0.5 text-sm text-ink-2">
            Leads asignados del {fmtDay(from)} al {fmtDay(to)}{lineLabel ? ` · línea: ${lineLabel}` : " · todas las líneas"}
          </p>
        </div>
        <PrintButton label="Descargar reporte en PDF" />
      </section>

      <div className="space-y-1 print:hidden">
        <LiveBadge spendSyncedAt={freshness.spendSyncedAt} lastLeadAt={freshness.lastLeadAt} />
        <p className="text-xs text-ink-3">Estas cifras son las actuales: cambian durante el día a medida que se gasta en Meta y entran leads. Son los mismos datos que ve el equipo, sin ajustes.</p>
      </div>
      <p className="hidden text-xs text-ink-2 print:block">
        Datos al <LocalTime iso={generatedAt} showZone />.{" "}
        Gasto de Meta actualizado: {freshness.spendSyncedAt ? <LocalTime iso={freshness.spendSyncedAt} showZone /> : "sin datos"}.
      </p>

      <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label={withAmount.length > 0 && !manual ? "Total pagado" : "Presupuesto"} value={fmtMoney(r.budget)}
          hint={r.budget === null ? "Escríbelo arriba para ver el saldo" : withAmount.length > 0 && !manual ? `${fmtInt(withAmount.length)} ${withAmount.length === 1 ? "pago" : "pagos"} registrados` : "Escrito a mano"} />
        <Kpi label={consumedLabel} value={fmtMoney(v.consumed)} accent
          hint={`${fmtInt(v.agentLeads)} ${v.agentLeads === 1 ? "lead" : "leads"}${pctUsed !== null ? ` · ${fmtPct(pctUsed)} usado` : ""}`} />
        {v.remaining !== null && v.remaining < 0
          ? <Kpi label="Se pasó por" value={fmtMoney(-v.remaining)} critical hint="Consumió más de lo pagado" />
          : <Kpi label={you ? "Te queda" : "Le queda"} value={fmtMoney(v.remaining)} hint={v.remaining === null ? "Falta el presupuesto" : `de ${fmtMoney(r.budget)}`} />}
        <Kpi label="Alcanza para" value={v.leadsLeft !== null ? `≈ ${fmtInt(v.leadsLeft)} leads` : "—"}
          hint={v.avgCpl ? `a ${fmtMoney(v.avgCpl)} por lead (CPL promedio)` : "Sin CPL todavía"} />
      </section>

      {showStrip && (
        <Card title={lineLabel ? `${lineLabel} vs. todas las líneas` : "Consumo por línea de trabajo"}>
          <div className="flex flex-wrap items-stretch gap-2 text-sm">
            {byLine.map((x, i) => (
              <div key={x.key} className="flex items-center gap-2">
                {i > 0 && <span aria-hidden="true" className="text-lg text-ink-3">+</span>}
                <div className={`rounded-xl border px-3 py-2 ${x.key === lineaSel ? "border-accent bg-accent-soft" : "border-line"}`}>
                  <p className="text-xs text-ink-3">{x.label}{x.key === lineaSel ? " · la que estás viendo" : ""}</p>
                  <p className="font-semibold tabular-nums text-ink">{fmtMoney(x.consumed)}</p>
                  <p className="text-xs text-ink-3">{fmtInt(x.leads)} {x.leads === 1 ? "lead" : "leads"}</p>
                </div>
              </div>
            ))}
            <span aria-hidden="true" className="self-center text-lg text-ink-3">=</span>
            <div className="rounded-xl border border-line bg-surface-2/60 px-3 py-2">
              <p className="text-xs text-ink-3">Todas las líneas</p>
              <p className="font-semibold tabular-nums text-ink">{fmtMoney(r.consumed)}</p>
              <p className="text-xs text-ink-3">{fmtInt(r.agentLeads)} {r.agentLeads === 1 ? "lead" : "leads"}</p>
            </div>
          </div>
          {lineLabel && (
            <p className="mt-3 text-xs text-ink-3">
              Las tarjetas de arriba (consumido, {you ? "te" : "le"} queda, alcanza para) son solo de {lineLabel}. Para ver el total, elige
              «Todas las líneas» en «Gasto por línea de trabajo».
            </p>
          )}
        </Card>
      )}

      <Card flush title="Por campaña"
        subtitle={`Solo campañas de las que ${you ? "recibiste" : `${firstName} recibió`} leads. Pulsa la cifra de leads para ver cada uno.`}>
        <div className="relative overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-y border-line bg-surface-2/60 text-xs text-ink-3">
              <tr>
                <th className="px-5 py-2 text-left font-medium">Campaña</th>
                {showSpend && <th className={th}>Gasto en Meta</th>}
                {showTotal && <th className={th}>Leads de la campaña</th>}
                <th className={th}>CPL real</th>
                <th className={th}>Leads de {firstName}</th>
                <th className="px-5 py-2 text-right font-medium">Consumido por {firstName}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {v.lines.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-4 text-sm text-ink-2">
                    {you ? "Todavía no tienes" : `${agentName} todavía no tiene`} leads de Meta asignados en el CRM
                    {lineLabel ? ` de ${lineLabel}` : ""} entre el {fmtDay(from)} y el {fmtDay(to)}: lo consumido es $0.00.
                    Cuando {you ? "te" : "le"} asignen leads aparecerán aquí al instante.
                  </td>
                </tr>
              ) : v.lines.map((l) => (
                <tr key={l.campaignId} className={l.campaignId === campana ? "bg-accent-soft/50" : undefined}>
                  <td className="px-5 py-2 text-left font-medium text-ink">{l.campaignName}</td>
                  {showSpend && <td className={`${td} text-ink-2`}>{fmtMoney(l.spend)}</td>}
                  {showTotal && <td className={`${td} text-ink-2`}>{fmtInt(l.leadsTotal)}</td>}
                  <td className={`${td} text-ink-2`}>{fmtMoney(l.cpl)}</td>
                  <td className={td}>
                    <Link href={`${href({ campana: l.campaignId === campana ? null : l.campaignId })}#leads-campana`} className="font-medium text-accent hover:underline">
                      {fmtInt(l.agentLeads)}
                    </Link>
                  </td>
                  <td className="px-5 py-2 text-right font-medium tabular-nums text-ink">{fmtMoney(l.consumed)}</td>
                </tr>
              ))}
            </tbody>
            {v.lines.length > 0 && (
              <tfoot className="border-t border-line bg-surface-2/40 font-semibold">
                <tr>
                  <td className="px-5 py-2 text-left text-ink">Total</td>
                  {showSpend && <td className={td} />}
                  {showTotal && <td className={td} />}
                  <td className={`${td} text-ink-2`}>{fmtMoney(v.avgCpl)}</td>
                  <td className={td}>{fmtInt(v.agentLeads)}</td>
                  <td className="px-5 py-2 text-right tabular-nums text-ink">{fmtMoney(v.consumed)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </Card>

      {open && (
        <Card id="leads-campana" flush title={`Leads de ${agentName} · ${open.campaignName}`}
          subtitle={`${fmtInt(open.leads.length)} leads · ${fmtInt(open.leads.filter((x) => x.hasCita).length)} con cita · ${fmtInt(open.leads.filter((x) => x.won).length)} ganados`}
          aside={<Link href={href({ campana: null })} className="rounded-lg border border-line px-2.5 py-1 text-xs font-medium text-ink-2 hover:bg-surface-2 print:hidden">Cerrar ✕</Link>}>
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-y border-line bg-surface-2/60 text-xs text-ink-3">
                <tr>
                  <th className="px-5 py-2 text-left font-medium">Nombre</th>
                  <th className="px-3 py-2 text-left font-medium">Entró</th>
                  <th className="px-3 py-2 text-left font-medium">Cita</th>
                  <th className="px-3 py-2 text-left font-medium">Ganado</th>
                  <th className="px-5 py-2 text-right font-medium">Costo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {open.leads.map((x) => (
                  <tr key={x.contactId}>
                    <td className="px-5 py-2 text-left">
                      <a href={x.contactUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-ink hover:text-accent">
                        {x.name?.trim() || "Sin nombre"} <span aria-hidden="true" className="text-ink-3">↗</span>
                        <span className="sr-only"> (abre el contacto en el CRM en una pestaña nueva)</span>
                      </a>
                    </td>
                    <td className="px-3 py-2 text-ink-2"><LocalTime iso={x.createdAt} /></td>
                    <td className="px-3 py-2 text-ink-2">{x.hasCita ? <>Sí{x.appointmentAt && <> · <LocalTime iso={x.appointmentAt} /></>}</> : "No"}</td>
                    <td className={`px-3 py-2 ${x.won ? "font-medium text-good-ink" : "text-ink-2"}`}>{x.won ? "Sí" : "No"}</td>
                    <td className="px-5 py-2 text-right tabular-nums text-ink">{fmtMoney(x.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {r.lines.length === 0 && (
        <Card title="CPL actual de las campañas activas"
          subtitle={`Lo que cuesta hoy cada lead en las campañas encendidas (${fmtDay(from)} – ${fmtDay(to)}). Es lo que se ${you ? "te" : "le"} cobrará por cada lead que ${you ? "te" : "le"} asignen.`}>
          {activeCpl.length === 0 ? <p className="text-sm text-ink-3">No hay campañas activas ahora mismo.</p> : (
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {activeCpl.map((c) => (
                <li key={c.id} className="flex items-baseline justify-between gap-2 rounded-xl border border-line px-3 py-2">
                  <span className="truncate text-sm text-ink" title={c.name}>{c.name}</span>
                  <span className="shrink-0 font-semibold tabular-nums text-ink">{fmtMoney(c.cpl)}<span className="ml-1 text-xs font-normal text-ink-3">por lead</span></span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {noLeads.length > 0 && (
        <Card flush title={`Campañas que gastaron sin traer leads · ${fmtMoney(noLeads.reduce((t, c) => t + c.spend, 0))}`}
          subtitle={`Solo lo ven los administradores. Entre el ${fmtDay(from)} y el ${fmtDay(to)} estas campañas gastaron en Meta pero ningún lead llegó al CRM${lineLabel ? ` (línea ${lineLabel})` : ""}, así que ese gasto no se le cobra a ${agentName} ni a ningún otro agente: no cambia su consumo ni su saldo. Se incluye para que el reporte muestre todo lo gastado en Meta.`}>
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-y border-line bg-surface-2/60 text-xs text-ink-3">
                <tr>
                  <th className="px-5 py-2 text-left font-medium">Campaña</th>
                  <th className="px-5 py-2 text-right font-medium">Gasto en Meta</th>
                  <th className="px-5 py-2 text-right font-medium">Cobrado a {firstName}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {noLeads.map((c) => (
                  <tr key={c.campaignId}>
                    <td className="px-5 py-2 text-left text-ink">{c.campaignName}</td>
                    <td className="px-5 py-2 text-right tabular-nums text-ink">{fmtMoney(c.spend)}</td>
                    <td className="px-5 py-2 text-right tabular-nums text-ink-3">$0.00</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Card flush title={you ? "Mis pagos" : `Pagos de ${agentName}`}
        subtitle={`Lo que ${you ? "has pagado" : "ha pagado"} de presupuesto (todas las fechas). Su suma llena «${you ? "Tu presupuesto" : "Presupuesto"}».`}>
        <div className="px-5 pb-3 print:hidden"><PaymentUploader agentId={agentId} actions={paymentActions} /></div>
        {payments.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">Todavía no hay pagos registrados.</p> : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-y border-line bg-surface-2/60 text-xs text-ink-3">
                <tr>
                  <th className="px-5 py-2 text-left font-medium">Fecha</th>
                  <th className={th}>Monto</th>
                  <th className="px-3 py-2 text-left font-medium">Referencia</th>
                  <th className="px-3 py-2 text-left font-medium">Comprobante</th>
                  <th className="px-3 py-2 text-left font-medium">Nota</th>
                  <th className="px-5 py-2 text-right font-medium print:hidden"><span className="sr-only">Borrar</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {payments.map((p) => (
                  <tr key={p.id}>
                    <td className="whitespace-nowrap px-5 py-2 text-ink">{p.paidAt ? fmtDay(p.paidAt) : "Sin fecha"}</td>
                    <td className={`${td} font-medium text-ink`}>{fmtMoney(p.amount)}</td>
                    <td className="px-3 py-2 text-ink-2">{p.reference ?? "—"}</td>
                    <td className="px-3 py-2 text-ink-2">
                      {p.fileUrl ? (
                        <a href={p.fileUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                          {p.fileName?.toLowerCase().endsWith(".pdf") ? "Ver PDF" : "Ver captura"} ↗
                        </a>
                      ) : "—"}
                      {p.hasOcr && <span className="ml-1.5 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-ink-3">leído con OCR</span>}
                    </td>
                    <td className="px-3 py-2 text-ink-2">{p.notes ?? ""}</td>
                    <td className="px-5 py-2 text-right print:hidden"><DeletePaymentButton agentId={agentId} id={p.id} remove={paymentActions.remove} /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-line bg-surface-2/40 font-semibold">
                <tr>
                  <td className="px-5 py-2 text-ink">Total pagado</td>
                  <td className={`${td} text-ink`}>{fmtMoney(paidTotal)}</td>
                  <td colSpan={4} />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Card>

      <Card title={`Cómo se calcula lo consumido por ${agentName}${lineLabel ? ` · ${lineLabel}` : ""}`}>
        <div className="space-y-2 text-sm text-ink-2">
          <p>
            Cada lead de Meta que el CRM {you ? "te" : "le"} asignó entre el {fmtDay(from)} y el {fmtDay(to)} cuesta el CPL real de su campaña en
            esas mismas fechas: lo gastado en Meta en la campaña ÷ todos los leads de esa campaña que llegaron al CRM (de todos los agentes).
          </p>
          {v.lines.length === 0 ? <p>Sin leads asignados en este rango: lo consumido es <strong className="text-ink">$0.00</strong>.</p> : (
            <>
              <ul className="space-y-1">
                {v.lines.map((l) => (
                  <li key={l.campaignId}>
                    <span className="font-medium text-ink">{l.campaignName}:</span>{" "}
                    {showSpend && showTotal && l.spend !== null && l.leadsTotal !== null && (
                      <>CPL = {fmtMoney(l.spend)} ÷ {fmtInt(l.leadsTotal)} leads = {fmtMoney(l.cpl)}; </>
                    )}
                    {fmtInt(l.agentLeads)} {l.agentLeads === 1 ? "lead" : "leads"} × {fmtMoney(l.cpl)} = <strong className="text-ink">{fmtMoney(l.consumed)}</strong>
                  </li>
                ))}
              </ul>
              {v.lines.length > 1 && (
                <p>Total: {v.lines.map((l) => fmtMoney(l.consumed)).join(" + ")} = <strong className="text-ink">{fmtMoney(v.consumed)}</strong></p>
              )}
            </>
          )}
          {r.budget !== null && v.remaining !== null && (
            <p>
              Presupuesto {fmtMoney(r.budget)} − {fmtMoney(v.consumed)} ={" "}
              {v.remaining >= 0
                ? <>{you ? "te" : "le"} quedan <strong className="text-ink">{fmtMoney(v.remaining)}</strong>{v.leadsLeft !== null && v.avgCpl ? <>, que a {you ? "tu" : "su"} CPL promedio ({fmtMoney(v.avgCpl)}) alcanzan para unos <strong className="text-ink">{fmtInt(v.leadsLeft)} leads</strong> más</> : null}.</>
                : <>se pasó por <strong className="text-critical">{fmtMoney(-v.remaining)}</strong>.</>}
            </p>
          )}
        </div>
      </Card>
    </div>
  );
}

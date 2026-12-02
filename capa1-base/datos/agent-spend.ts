import "server-only";
import { getLeads } from "@base/datos/leads";
import { getRollup } from "@base/datos/metrics";

// Gasto por agente: la inversión de cada anuncio se reparte en partes iguales entre los leads que ese anuncio
// trajo en el rango, y cada parte se le carga al agente que tiene asignado ese lead. Lo que gastó un anuncio sin
// leads no es de ningún agente ("sin leads"). Solo para administradores (la página lo comprueba).

export type AgentSpend = {
  agentId: string | null; agentName: string;
  leads: number; spend: number; contacted: number; responded: number; appointments: number; won: number;
};
export type AgentSpendReport = {
  agents: AgentSpend[];       // de mayor a menor gasto; "Sin agente asignado" incluido si hay
  totalSpend: number;         // inversión del rango (todas las campañas del alcance)
  unassignedSpend: number;    // leads sin agente
  noLeadSpend: number;        // anuncios que gastaron sin traer leads
  totalLeads: number;
};

export async function getAgentSpend(from: string, to: string, campaigns: string[]): Promise<AgentSpendReport> {
  const [leads, ads] = await Promise.all([
    getLeads({ from, to, campaigns, filter: "todos" }),
    getRollup(from, to, "ad", campaigns),
  ]);
  const leadsPerAd = new Map<string, number>();
  for (const l of leads) if (l.ad_id) leadsPerAd.set(l.ad_id, (leadsPerAd.get(l.ad_id) ?? 0) + 1);
  const spendPerAd = new Map(ads.map((a) => [a.key, a.spend]));

  const byAgent = new Map<string, AgentSpend>();
  for (const l of leads) {
    const key = l.assigned_to ?? "";
    const row = byAgent.get(key) ?? {
      agentId: l.assigned_to, agentName: l.assigned_to ? (l.agent_name ?? "Agente sin nombre") : "Sin agente asignado",
      leads: 0, spend: 0, contacted: 0, responded: 0, appointments: 0, won: 0,
    };
    row.leads++;
    if (l.ad_id) row.spend += (spendPerAd.get(l.ad_id) ?? 0) / (leadsPerAd.get(l.ad_id) ?? 1);
    if (l.first_human_at) row.contacted++;
    if (l.responded) row.responded++;
    if (l.has_cita) row.appointments++;
    if (l.opp_status === "won") row.won++;
    byAgent.set(key, row);
  }
  const totalSpend = ads.reduce((s, a) => s + a.spend, 0);
  const noLeadSpend = ads.filter((a) => !leadsPerAd.has(a.key)).reduce((s, a) => s + a.spend, 0);
  return {
    agents: [...byAgent.values()].sort((a, b) => b.spend - a.spend || b.leads - a.leads),
    totalSpend, noLeadSpend, unassignedSpend: byAgent.get("")?.spend ?? 0, totalLeads: leads.length,
  };
}

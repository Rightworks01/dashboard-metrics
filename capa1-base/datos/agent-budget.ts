import "server-only";
import { z } from "zod";
import { supabaseServer } from "@base/conexiones/supabase/server";
import { ghlLinks } from "@base/datos/leads";

// Consumo por agente («Mi consumo», Reportes → Presupuesto por agente y Gasto por agente). La lógica vive en SQL
// (migración `agent_consumption`): agent_consumption(from, to, agent) devuelve una fila por lead del rango ASIGNADO
// en el CRM al agente, con el CPL real de su campaña (gasto de Meta ÷ todos los leads de la campaña que llegaron
// al CRM en el rango). Un agente solo puede pedir el suyo y NO recibe el gasto ni el total de leads (llegan null).
const num = z.union([z.number(), z.string()]).transform(Number);
const numOrNull = z.union([z.number(), z.string()]).nullable().transform((v) => (v === null ? null : Number(v)));

const row = z.object({
  contact_id: z.string(), id_ghl: z.string(), name: z.string().nullable(), created_at: z.string(),
  campaign_id: z.string(), campaign_name: z.string().nullable(), assigned_to: z.string().nullable(),
  people: z.array(z.string()), share: num, has_cita: z.boolean(), appointment_at: z.string().nullable(),
  appointment_status: z.string().nullable(), won: z.boolean().nullable(),
  campaign_cpl: numOrNull, campaign_spend: numOrNull, campaign_leads: numOrNull, range_followers_pending: num,
});

export type BudgetLead = {
  contactId: string; name: string | null; createdAt: string; contactUrl: string;
  share: number; cost: number; hasCita: boolean;
  appointmentAt: string | null; appointmentStatus: string | null; won: boolean;
};
export type BudgetLine = {
  campaignId: string; campaignName: string;
  spend: number | null; leadsTotal: number | null; // null si quien mira es un agente
  cpl: number | null; agentLeads: number; consumed: number; leads: BudgetLead[];
};
export type AgentBudget = {
  agentId: string; budget: number | null; lines: BudgetLine[]; agentLeads: number; consumed: number;
  remaining: number | null; avgCpl: number | null; leadsLeft: number | null;
};

/** Monto escrito en el formulario ("$1,250.00" → 1250). Vacío o inválido = null. */
export function parseBudget(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Totales de un grupo de campañas (todas o las de una línea) contra el presupuesto. */
export function summarize(lines: BudgetLine[], budget: number | null) {
  const agentLeads = lines.reduce((s, l) => s + l.agentLeads, 0);
  const consumed = lines.reduce((s, l) => s + l.consumed, 0);
  const remaining = budget === null ? null : budget - consumed;
  const avgCpl = agentLeads > 0 && consumed > 0 ? consumed / agentLeads : null;
  const leadsLeft = remaining === null ? null : remaining <= 0 ? 0 : avgCpl ? Math.floor(remaining / avgCpl) : null;
  return { agentLeads, consumed, remaining, avgCpl, leadsLeft };
}

export async function buildAgentBudget(from: string, to: string, agentId: string, budget: number | null): Promise<AgentBudget> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase.rpc("agent_consumption", { p_from: from, p_to: to, p_agent: agentId });
  if (error) throw new Error(`agent_consumption: ${error.message}`);
  const rows = z.array(row).parse(data ?? []);
  const byCampaign = new Map<string, BudgetLine>();
  for (const r of rows) {
    const line = byCampaign.get(r.campaign_id) ?? {
      campaignId: r.campaign_id, campaignName: r.campaign_name ?? `Campaña ${r.campaign_id}`,
      spend: r.campaign_spend, leadsTotal: r.campaign_leads, cpl: r.campaign_cpl, agentLeads: 0, consumed: 0, leads: [],
    };
    const cost = (r.campaign_cpl ?? 0) * r.share;
    line.agentLeads += r.share;
    line.consumed += cost;
    line.leads.push({
      contactId: r.contact_id, name: r.name, createdAt: r.created_at, contactUrl: ghlLinks(r.id_ghl, null).contact_url,
      share: r.share, cost, hasCita: r.has_cita,
      appointmentAt: r.appointment_at, appointmentStatus: r.appointment_status, won: !!r.won,
    });
    byCampaign.set(r.campaign_id, line);
  }
  const lines = [...byCampaign.values()].sort((a, b) => b.consumed - a.consumed);
  for (const l of lines) l.leads.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { agentId, budget, lines, ...summarize(lines, budget) };
}

// Gasto por agente (solo admins): consumo de cada agente por campaña (agents_consumption_campaigns) + lo pagado por
// cada agente (acumulado, sin filtrar por fecha). `keep` = qué campañas cuentan (p. ej. las de una línea); null = todas.
export type AgentSpendRow = { agentId: string | null; leads: number; consumed: number; paid: number; remaining: number | null; avgCpl: number | null };
/** Campaña que gastó en el rango sin traer ningún lead al CRM: su gasto se reporta, pero no se le cobra a nadie. */
export type NoLeadSpend = { campaignId: string; campaignName: string; spend: number };

const campaignRow = z.object({ agent_id: z.string().nullable(), campaign_id: z.string(), campaign_name: z.string().nullable(), leads: num, consumed: num });

type KeepCampaign = ((campaignId: string, campaignName: string | null) => boolean) | null;

/**
 * Campañas que gastaron en Meta en el rango sin traer ningún lead al CRM (solo quien ve todo: la función SQL se lo
 * niega a un agente). Ese gasto no se le cobra a nadie; se reporta a los administradores para que el total cuadre.
 */
export async function getCampaignsWithoutLeads(from: string, to: string, keep: KeepCampaign): Promise<NoLeadSpend[]> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase.rpc("campaigns_spend_without_leads", { p_from: from, p_to: to });
  if (error) throw new Error(`campaigns_spend_without_leads: ${error.message}`);
  return z.array(z.object({ campaign_id: z.string(), campaign_name: z.string().nullable(), spend: num })).parse(data ?? [])
    .filter((c) => !keep || keep(c.campaign_id, c.campaign_name))
    .map((c) => ({ campaignId: c.campaign_id, campaignName: c.campaign_name ?? `Campaña ${c.campaign_id}`, spend: c.spend }))
    .sort((a, b) => b.spend - a.spend);
}

export async function getAgentsSpend(
  from: string, to: string, keep: KeepCampaign,
): Promise<{ rows: AgentSpendRow[]; noLeads: NoLeadSpend[] }> {
  const supabase = await supabaseServer();
  const [cons, pays, noLeads] = await Promise.all([
    supabase.rpc("agents_consumption_campaigns", { p_from: from, p_to: to }),
    supabase.from("budget_payments").select("agent_id, amount"),
    getCampaignsWithoutLeads(from, to, keep),
  ]);
  if (cons.error) throw new Error(`agents_consumption_campaigns: ${cons.error.message}`);
  if (pays.error) throw new Error(`budget_payments: ${pays.error.message}`);
  const paid = new Map<string, number>();
  for (const p of pays.data ?? []) paid.set(p.agent_id as string, (paid.get(p.agent_id as string) ?? 0) + Number(p.amount ?? 0));
  const byAgent = new Map<string, { agentId: string | null; leads: number; consumed: number }>();
  for (const r of z.array(campaignRow).parse(cons.data ?? [])) {
    if (keep && !keep(r.campaign_id, r.campaign_name)) continue;
    const key = r.agent_id ?? "";
    const a = byAgent.get(key) ?? { agentId: r.agent_id, leads: 0, consumed: 0 };
    a.leads += r.leads;
    a.consumed += r.consumed;
    byAgent.set(key, a);
  }
  const out: AgentSpendRow[] = [...byAgent.values()].map((r) => {
    const p = r.agentId ? paid.get(r.agentId) ?? 0 : 0;
    return { ...r, paid: p, remaining: r.agentId && p > 0 ? p - r.consumed : null, avgCpl: r.leads > 0 ? r.consumed / r.leads : null };
  });
  for (const [agentId, p] of paid) if (!out.some((r) => r.agentId === agentId)) out.push({ agentId, leads: 0, consumed: 0, paid: p, remaining: p, avgCpl: null });
  out.sort((a, b) => Number(a.agentId === null) - Number(b.agentId === null) || b.consumed - a.consumed);
  return { rows: out, noLeads };
}

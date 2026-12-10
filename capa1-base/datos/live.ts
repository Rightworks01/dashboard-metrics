import "server-only";
import { z } from "zod";
import { supabaseServer } from "@base/conexiones/supabase/server";

// CPL en vivo por campaña (también para cuentas de agente: live_cpl NUNCA devuelve el gasto) y frescura de los
// datos: última vez que se guardó gasto de Meta y último lead de Meta que entró.
export type Freshness = { spendSyncedAt: string | null; lastLeadAt: string | null };
export type LiveCpl = { cpl: Map<string, number | null>; freshness: Freshness };

const row = z.object({
  campaign_id: z.string().nullable(),
  cpl: z.union([z.number(), z.string()]).nullable().transform((v) => (v === null ? null : Number(v))),
  spend_synced_at: z.string().nullable(),
  last_lead_at: z.string().nullable(),
});

export async function getLiveCpl(from: string, to: string, campaigns: string[] | null): Promise<LiveCpl> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase.rpc("live_cpl", { p_from: from, p_to: to, p_campaigns: campaigns?.length ? campaigns : null });
  if (error) throw new Error(`live_cpl: ${error.message}`);
  const rows = z.array(row).parse(data ?? []);
  const cpl = new Map<string, number | null>();
  for (const r of rows) if (r.campaign_id) cpl.set(r.campaign_id, r.cpl);
  const f = rows[0];
  return { cpl, freshness: { spendSyncedAt: f?.spend_synced_at ?? null, lastLeadAt: f?.last_lead_at ?? null } };
}

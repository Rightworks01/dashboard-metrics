import { fetchJson } from "@base/conexiones/http";
import { supabaseAdmin, upsertRows, type Row } from "@base/conexiones/supabase/admin";
import { graphUrl, metaAccountId, metaRetryable } from "@base/conexiones/meta/client";
import { logError } from "@base/conexiones/log";

type MetaAction = { action_type: string; value: string };

type InsightRow = {
  ad_id: string;
  adset_id?: string;
  campaign_id?: string;
  date_start: string;
  spend?: string;
  impressions?: string;
  clicks?: string;
  actions?: MetaAction[];
  video_thruplay_watched_actions?: MetaAction[];
};

type InsightsPage = { data: InsightRow[]; paging?: { next?: string } };

const FIELDS = [
  "ad_id",
  "adset_id",
  "campaign_id",
  "spend",
  "impressions",
  "clicks",
  "actions",
  "video_thruplay_watched_actions",
].join(",");

const actionValue = (actions: MetaAction[] | undefined, type: string): number =>
  Number(actions?.find((a) => a.action_type === type)?.value ?? 0);

const ymd = (date: Date): string => date.toISOString().slice(0, 10);

function toRow(r: InsightRow, syncedAt: string): Row {
  return {
    ad_id: r.ad_id,
    date: r.date_start, // en la zona horaria de la cuenta publicitaria
    campaign_id: r.campaign_id ?? null,
    adset_id: r.adset_id ?? null,
    spend: Number(r.spend ?? 0),
    impressions: Number(r.impressions ?? 0),
    clicks: Number(r.clicks ?? 0),
    leads_reported: actionValue(r.actions, "lead"),
    video_3s: actionValue(r.actions, "video_view"),
    video_thruplay: actionValue(r.video_thruplay_watched_actions, "video_view"),
    synced_at: syncedAt,
  };
}

// Meta no entrega en Insights los anuncios archivados o borrados si no se piden: sin este filtro, el gasto de un anuncio
// que se archiva o borra después de gastar podía quedar fuera del dashboard.
const ALL_AD_STATUSES = [
  "ACTIVE", "PAUSED", "DELETED", "ARCHIVED", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "DISAPPROVED", "PENDING_REVIEW",
  "PREAPPROVED", "PENDING_BILLING_INFO", "IN_PROCESS", "WITH_ISSUES",
];

/** Descarga por anuncio y día un rango (YYYY-MM-DD), opcionalmente solo de unas campañas, y lo guarda. */
async function downloadAdDays(since: string, until: string, campaignIds?: string[]): Promise<number> {
  const filtering: { field: string; operator: string; value: string[] }[] = [
    { field: "ad.effective_status", operator: "IN", value: ALL_AD_STATUSES },
  ];
  if (campaignIds?.length) filtering.push({ field: "campaign.id", operator: "IN", value: campaignIds });

  const syncedAt = new Date().toISOString();
  const rows: Row[] = [];
  const params = { level: "ad", time_increment: "1", fields: FIELDS, time_range: JSON.stringify({ since, until }), limit: "500" };
  let url: string | undefined = graphUrl(`act_${metaAccountId()}/insights`, { ...params, filtering: JSON.stringify(filtering) });
  let first: InsightsPage;
  try {
    first = await fetchJson<InsightsPage>(url, {}, "Meta insights", metaRetryable);
  } catch (error) {
    // Si Meta rechaza algún estado del filtro, no se pierde la descarga: se repite sin el filtro de estados.
    if (campaignIds?.length) throw error;
    logError("meta.insights.statusFilter", error);
    first = await fetchJson<InsightsPage>(graphUrl(`act_${metaAccountId()}/insights`, params), {}, "Meta insights", metaRetryable);
  }
  rows.push(...first.data.map((r) => toRow(r, syncedAt)));
  url = first.paging?.next;
  while (url) {
    const page: InsightsPage = await fetchJson<InsightsPage>(url, {}, "Meta insights", metaRetryable);
    rows.push(...page.data.map((r) => toRow(r, syncedAt)));
    url = page.paging?.next;
  }
  await upsertRows("meta_ads_daily", rows, "ad_id,date");
  return rows.length;
}

/**
 * Re-descarga los últimos `days` días por anuncio y día. Meta corrige el gasto de un día hasta ~28 días después,
 * por eso la descarga nocturna revisa 30 días (antes 3).
 */
export async function syncMetaAds(days: number) {
  const until = new Date();
  const since = new Date(until.getTime() - days * 86_400_000);
  const rows = await downloadAdDays(ymd(since), ymd(until));
  return { rows, since: ymd(since), until: ymd(until) };
}

// ---- Cuadre con el total de Meta ----

export type SpendCheckRow = { campaign_id: string; name: string | null; meta: number; dashboard: number; diff: number };
export type SpendCheck = { checked_at: string; tolerance: number; mismatches: SpendCheckRow[] };

const TOLERANCE = 0.05; // dólares: redondeos de centavos
export const SPEND_CHECK_KEY = "meta_spend_check";

type CampaignTotal = { campaign_id?: string; campaign_name?: string; spend?: string };

/** Gasto total de cada campaña según Meta (toda su vida, la misma cifra que «Amount spent» en el administrador). */
async function metaCampaignTotals(): Promise<Map<string, { name: string | null; spend: number }>> {
  const out = new Map<string, { name: string | null; spend: number }>();
  let url: string | undefined = graphUrl(`act_${metaAccountId()}/insights`, {
    level: "campaign",
    date_preset: "maximum",
    fields: "campaign_id,campaign_name,spend",
    filtering: JSON.stringify([{ field: "campaign.effective_status", operator: "IN", value: ["ACTIVE", "PAUSED", "DELETED", "ARCHIVED", "IN_PROCESS", "WITH_ISSUES"] }]),
    limit: "500",
  });
  while (url) {
    const page: { data: CampaignTotal[]; paging?: { next?: string } } = await fetchJson(url, {}, "Meta campaign totals", metaRetryable);
    for (const r of page.data) {
      if (!r.campaign_id) continue;
      out.set(r.campaign_id, { name: r.campaign_name ?? null, spend: Number(r.spend ?? 0) });
    }
    url = page.paging?.next;
  }
  return out;
}

/** Suma del gasto guardado en el dashboard por campaña, y el primer día con datos. */
async function dashboardCampaignTotals(): Promise<Map<string, { spend: number; first: string }>> {
  const { data, error } = await supabaseAdmin().rpc("meta_spend_by_campaign");
  if (error) throw new Error(`meta_spend_by_campaign: ${error.message}`);
  const out = new Map<string, { spend: number; first: string }>();
  for (const r of (data ?? []) as { campaign_id: string; spend: number | string; first_day: string }[]) {
    out.set(r.campaign_id, { spend: Number(r.spend), first: r.first_day });
  }
  return out;
}

function compare(
  meta: Map<string, { name: string | null; spend: number }>,
  dash: Map<string, { spend: number; first: string }>,
): SpendCheckRow[] {
  const ids = new Set([...meta.keys(), ...dash.keys()]);
  const rows: SpendCheckRow[] = [];
  for (const id of ids) {
    const m = meta.get(id)?.spend ?? 0;
    const d = dash.get(id)?.spend ?? 0;
    const diff = Math.round((m - d) * 100) / 100;
    if (Math.abs(diff) > TOLERANCE) rows.push({ campaign_id: id, name: meta.get(id)?.name ?? null, meta: m, dashboard: d, diff });
  }
  return rows.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
}

/**
 * Cuadre: compara el total de cada campaña en Meta con la suma del dashboard. Las que no cuadran se vuelven a
 * descargar completas (desde su primer día) y se compara otra vez. Lo que siga sin cuadrar queda en
 * sync_state.meta_spend_check y Calidad de datos lo muestra.
 */
export async function reconcileMetaSpend(): Promise<{ checked: number; redownloaded: number; mismatches: number }> {
  const meta = await metaCampaignTotals();
  let mismatches = compare(meta, await dashboardCampaignTotals());
  let redownloaded = 0;
  if (mismatches.length) {
    const dash = await dashboardCampaignTotals();
    const ids = mismatches.map((m) => m.campaign_id);
    // Desde el primer día de la campaña: el de su inicio en Meta (meta_campaigns) o el primero con gasto guardado.
    // (El `date_start` del total con date_preset=maximum es el inicio de la ventana de 37 meses, no de la campaña.)
    const { data: starts } = await supabaseAdmin().from("meta_campaigns").select("id, start_time, created_time").in("id", ids);
    const startOf = new Map(
      ((starts ?? []) as { id: string; start_time: string | null; created_time: string | null }[])
        .map((c) => [c.id, (c.start_time ?? c.created_time ?? "").slice(0, 10)]),
    );
    const firsts = ids.flatMap((id) => [startOf.get(id), dash.get(id)?.first]).filter((d): d is string => !!d).sort();
    const since = firsts[0] ?? ymd(new Date(Date.now() - 90 * 86_400_000));
    redownloaded = await downloadAdDays(since, ymd(new Date()), ids);
    mismatches = compare(meta, await dashboardCampaignTotals());
  }
  const check: SpendCheck = { checked_at: new Date().toISOString(), tolerance: TOLERANCE, mismatches };
  const { error } = await supabaseAdmin()
    .from("sync_state")
    .upsert({ key: SPEND_CHECK_KEY, value: JSON.stringify(check), updated_at: check.checked_at });
  if (error) throw new Error(`sync_state ${SPEND_CHECK_KEY}: ${error.message}`);
  return { checked: meta.size, redownloaded, mismatches: mismatches.length };
}

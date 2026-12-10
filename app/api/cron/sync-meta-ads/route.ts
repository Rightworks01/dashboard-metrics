import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@base/conexiones/cron-auth";
import { logError, logInfo } from "@base/conexiones/log";
import { syncMetaCampaigns } from "@base/conexiones/meta/campaigns";
import { reconcileMetaSpend, syncMetaAds } from "@base/conexiones/meta/sync";
import { refreshMetrics, supabaseAdmin } from "@base/conexiones/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const INITIAL_FLAG = "meta_initial_backfill_done";

// Instalación nueva: la primera corrida trae 90 días en vez de 3 (sin tener que pasar ?days a mano).
async function initialBackfillPending(): Promise<boolean> {
  const { data, error } = await supabaseAdmin().from("sync_state").select("value").eq("key", INITIAL_FLAG).maybeSingle();
  if (error) throw new Error(`sync_state ${INITIAL_FLAG}: ${error.message}`);
  return data?.value !== "1";
}

// Revisa 30 días cada noche (Meta corrige el gasto hasta ~28 días después). ?days=N para otro rango (máx. 90).
export async function GET(req: Request) {
  if (!isAuthorizedCron(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let days = Math.min(Number(new URL(req.url).searchParams.get("days")) || 30, 90);
  try {
    const initial = await initialBackfillPending();
    if (initial) days = 90;
    const [result, campaigns] = await Promise.all([syncMetaAds(days), syncMetaCampaigns()]);
    // Cuadre con el total de Meta por campaña: si no cuadra, vuelve a descargar esa campaña completa.
    // Si falla, se registra y la sincronización sigue (no debe tumbar la descarga diaria).
    const check = await reconcileMetaSpend().catch((error) => {
      logError("cron.sync-meta-ads.reconcile", error);
      return null;
    });
    // La vista se refresca aquí: es el job más frecuente (30 min en Pro, diario en Hobby)
    await refreshMetrics();
    if (initial) {
      const { error } = await supabaseAdmin()
        .from("sync_state")
        .upsert({ key: INITIAL_FLAG, value: "1", updated_at: new Date().toISOString() });
      if (error) throw new Error(`sync_state ${INITIAL_FLAG}: ${error.message}`);
    }
    logInfo("cron.sync-meta-ads", { ...result, ...campaigns, check });
    return NextResponse.json({ ok: true, ...result, ...campaigns, check });
  } catch (error) {
    logError("cron.sync-meta-ads", error, { days });
    return NextResponse.json({ error: "sync-meta-ads falló" }, { status: 500 });
  }
}

import "server-only";
import { logError, logInfo } from "@base/conexiones/log";
import { refreshMetrics, supabaseAdmin } from "@base/conexiones/supabase/admin";
import { syncMetaAds } from "@base/conexiones/meta/sync";

// Gasto de Meta "en vivo": al abrir Leads o Mi consumo, si el último gasto guardado tiene más de MAX_AGE_MIN,
// se pide a Meta el de ayer+hoy en segundo plano (la página lo llama con `after()`). Candado de LOCK_MIN en
// sync_state para no repetir la petición si varias personas abren la página a la vez.
const MAX_AGE_MIN = 30;
const LOCK_KEY = "meta_live_sync_started_at";
const LOCK_MIN = 5;

export async function refreshMetaSpendIfStale(): Promise<void> {
  try {
    const db = supabaseAdmin();
    const { data: last } = await db.from("meta_ads_daily").select("synced_at").order("synced_at", { ascending: false }).limit(1).maybeSingle();
    const ageMin = last?.synced_at ? (Date.now() - Date.parse(last.synced_at as string)) / 60_000 : Infinity;
    if (ageMin < MAX_AGE_MIN) return;
    const { data: lock } = await db.from("sync_state").select("value").eq("key", LOCK_KEY).maybeSingle();
    if (lock?.value && Date.now() - Date.parse(String(lock.value)) < LOCK_MIN * 60_000) return;
    const now = new Date().toISOString();
    await db.from("sync_state").upsert({ key: LOCK_KEY, value: now, updated_at: now });
    const r = await syncMetaAds(1); // solo ayer+hoy: rápido
    await refreshMetrics();
    logInfo("meta.live_sync", { ...r, previousAgeMin: Math.round(ageMin) });
  } catch (error) {
    logError("meta.live_sync", error);
  }
}

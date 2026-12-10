import "server-only";
import { supabaseAdmin } from "@base/conexiones/supabase/admin";
import { SPEND_CHECK_KEY, type SpendCheck } from "@base/conexiones/meta/sync";

export type { SpendCheck, SpendCheckRow } from "@base/conexiones/meta/sync";

/**
 * Último cuadre del gasto del dashboard contra el total de Meta por campaña (lo guarda `reconcileMetaSpend`).
 * sync_state no tiene lectura para `authenticated`: se lee con service role y solo lo pide una página con permiso.
 */
export async function getSpendCheck(): Promise<SpendCheck | null> {
  const { data, error } = await supabaseAdmin().from("sync_state").select("value").eq("key", SPEND_CHECK_KEY).maybeSingle();
  if (error || !data?.value) return null;
  try {
    return JSON.parse(String(data.value)) as SpendCheck;
  } catch {
    return null;
  }
}

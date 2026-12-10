import "server-only";
import { supabaseAdmin } from "@base/conexiones/supabase/admin";

// Espera compartida para quien NO es admin: si alguien sincronizó hace poco, no se vuelve a pedir a GHL/Meta.
// Devuelve los minutos que faltan (0 = se puede) y, si se puede, marca el inicio.
export async function takeSyncSlot(job: "ghl" | "meta", cooldownMin: number): Promise<number> {
  const db = supabaseAdmin();
  const key = `manual_sync_${job}_at`;
  const { data } = await db.from("sync_state").select("value").eq("key", key).maybeSingle();
  const last = data?.value ? Date.parse(String(data.value)) : 0;
  const left = cooldownMin - (Date.now() - last) / 60_000;
  if (left > 0) return Math.ceil(left);
  const now = new Date().toISOString();
  await db.from("sync_state").upsert({ key, value: now, updated_at: now });
  return 0;
}

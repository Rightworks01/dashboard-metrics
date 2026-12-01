import { ghlGet } from "@base/conexiones/ghl/client";
import { logError, logInfo } from "@base/conexiones/log";
import { supabaseAdmin } from "@base/conexiones/supabase/admin";

// Leads de la landing sin atribución de GHL: la landing deja una nota en el contacto con la URL de llegada, que
// trae utm_id = ID de la campaña de Meta. Aquí se lee esa nota (una sola vez por contacto) para corregir la
// campaña estimada por etiqueta (`infer_landing_attribution`). El anuncio se vuelve a estimar dentro de la campaña real.

const LANDING_TAG = "landing vercel";
const MAX_PER_RUN = 60;

type Pending = { id: string; id_ghl: string; meta_campaign_id: string | null };

/** ID de campaña en el texto de una nota ("…utm_id=1202…" o "utm_id: 1202…"); null si no está. */
export function campaignIdFromNote(body: string): string | null {
  let text = body;
  try {
    text = decodeURIComponent(body);
  } catch {
    // nota con % sueltos: se busca tal cual
  }
  return /utm_id\s*[=:]\s*(\d{6,})/i.exec(text)?.[1] ?? null;
}

export async function syncLandingNoteCampaigns(): Promise<{ checked: number; corrected: number }> {
  const db = supabaseAdmin();
  const { data, error } = await db
    .from("contacts")
    .select("id, id_ghl, meta_campaign_id")
    .contains("tags", [LANDING_TAG])
    .is("landing_note_checked_at", null)
    .or("attribution_inferred.eq.true,meta_ad_id.is.null")
    .order("created_at")
    .limit(MAX_PER_RUN)
    .returns<Pending[]>();
  if (error) throw new Error(`contacts landing notes: ${error.message}`);
  if (!data?.length) return { checked: 0, corrected: 0 };

  const { data: campaigns, error: campError } = await db.from("meta_campaigns").select("id").returns<{ id: string }[]>();
  if (campError) throw new Error(`meta_campaigns: ${campError.message}`);
  const known = new Set((campaigns ?? []).map((c) => c.id));

  let checked = 0;
  let corrected = 0;
  for (const c of data) {
    let campaignId: string | null = null;
    try {
      const res = await ghlGet<{ notes?: { body?: string | null }[] }>(`/contacts/${c.id_ghl}/notes`);
      for (const n of res.notes ?? []) {
        campaignId ??= n.body ? campaignIdFromNote(n.body) : null;
      }
    } catch (error) {
      // Contacto borrado en GHL: no hay nota que leer, se marca para no pedirlo en cada corrida
      if (!(error instanceof Error && /Contact not found/i.test(error.message))) {
        logError("ghl.landingNotes", error, { contact: c.id_ghl }); // se reintenta en la próxima corrida
        continue;
      }
    }
    checked++;
    // Solo campañas de esta cuenta; si coincide con la estimada no hay nada que cambiar
    const fix = campaignId && known.has(campaignId) && campaignId !== c.meta_campaign_id;
    const { error: updError } = await db.from("contacts").update({
      landing_note_checked_at: new Date().toISOString(),
      ...(fix ? { meta_campaign_id: campaignId, meta_ad_id: null, meta_adset_id: null, attribution_inferred: false } : {}),
    }).eq("id", c.id);
    if (updError) throw new Error(`update contact landing note: ${updError.message}`);
    if (fix) corrected++;
  }
  logInfo("ghl.landingNotes", { checked, corrected });
  return { checked, corrected };
}

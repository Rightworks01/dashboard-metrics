import { ghlGet } from "@base/conexiones/ghl/client";
import { logError, logInfo } from "@base/conexiones/log";
import { supabaseAdmin } from "@base/conexiones/supabase/admin";

// Leads de la landing sin atribución de GHL: la landing deja una nota en el contacto con la URL de llegada, que
// trae utm_id = ID de la campaña de Meta. Aquí se lee esa nota (una sola vez por contacto) para corregir la
// campaña estimada por etiqueta (`infer_landing_attribution`). El anuncio se vuelve a estimar dentro de la campaña real.

const LANDING_TAG = "landing vercel";
const MAX_PER_RUN = 60;

type Pending = { id: string; id_ghl: string; meta_campaign_id: string | null; meta_ad_id: string | null };
type AdRow = { id: string; name: string; campaign_id: string | null; adset_id: string | null };

/** ID de campaña en el texto de una nota ("…utm_id=1202…" o "utm_id: 1202…"); null si no está. */
export function campaignIdFromNote(body: string): string | null {
  return utmFromNote(body).campaignId;
}

const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Parámetros de la URL de llegada que la landing deja en la nota: utm_id = campaña, utm_term = conjunto y
 * utm_content = NOMBRE del anuncio (así están configurados los anuncios). Lee la URL si viene completa; si no,
 * busca "utm_x=valor" / "utm_x: valor" en el texto.
 */
export function utmFromNote(body: string): { campaignId: string | null; adsetId: string | null; adName: string | null } {
  const get = (key: string): string | null => {
    for (const raw of body.match(/https?:\/\/[^\s"'<>]+/g) ?? []) {
      try {
        const v = new URL(raw.replace(/&amp;/g, "&")).searchParams.get(key);
        if (v) return v.trim();
      } catch {
        // no era una URL válida: se sigue con el texto
      }
    }
    const m = new RegExp(`${key}\\s*[=:]\\s*([^&|\\n\\r]+)`, "i").exec(body);
    if (!m) return null;
    try {
      return decodeURIComponent(m[1].replace(/\+/g, " ")).trim();
    } catch {
      return m[1].trim();
    }
  };
  const id = (v: string | null) => (v && /^\d{6,}$/.test(v) ? v : null);
  return { campaignId: id(get("utm_id")), adsetId: id(get("utm_term")), adName: get("utm_content") };
}

/**
 * Lee la nota de cada lead de landing y le pone la campaña que dice (utm_id) y, si se puede, el anuncio exacto:
 * el del catálogo `meta_ads` con ese nombre (utm_content) dentro de ese conjunto (utm_term) o campaña. Con anuncio
 * exacto la atribución deja de ser estimada. Cada contacto se lee hasta resolverlo (una vez, si ya hay catálogo).
 */
export async function syncLandingNoteCampaigns(): Promise<{ checked: number; corrected: number; withCampaign: number; exactAd: number }> {
  const db = supabaseAdmin();
  const { data, error } = await db
    .from("contacts")
    .select("id, id_ghl, meta_campaign_id, meta_ad_id")
    .contains("tags", [LANDING_TAG])
    .is("landing_note_checked_at", null)
    .or("attribution_inferred.eq.true,meta_ad_id.is.null")
    .order("created_at")
    .limit(MAX_PER_RUN)
    .returns<Pending[]>();
  if (error) throw new Error(`contacts landing notes: ${error.message}`);
  if (!data?.length) return { checked: 0, corrected: 0, withCampaign: 0, exactAd: 0 };

  const [campaigns, adsRes] = await Promise.all([
    db.from("meta_campaigns").select("id").returns<{ id: string }[]>(),
    db.from("meta_ads").select("id, name, campaign_id, adset_id").limit(5000).returns<AdRow[]>(),
  ]);
  if (campaigns.error) throw new Error(`meta_campaigns: ${campaigns.error.message}`);
  const known = new Set((campaigns.data ?? []).map((c) => c.id));
  const ads = adsRes.error ? [] : (adsRes.data ?? []); // sin catálogo de anuncios: solo se corrige la campaña

  let checked = 0, corrected = 0, withCampaign = 0, exactAd = 0;
  for (const c of data) {
    let utm = { campaignId: null as string | null, adsetId: null as string | null, adName: null as string | null };
    try {
      const res = await ghlGet<{ notes?: { body?: string | null }[] }>(`/contacts/${c.id_ghl}/notes`);
      for (const n of res.notes ?? []) {
        if (!n.body) continue;
        const u = utmFromNote(n.body);
        utm = { campaignId: utm.campaignId ?? u.campaignId, adsetId: utm.adsetId ?? u.adsetId, adName: utm.adName ?? u.adName };
      }
    } catch (error) {
      // Contacto borrado en GHL: no hay nota que leer, se marca para no pedirlo en cada corrida
      if (!(error instanceof Error && /Contact not found/i.test(error.message))) {
        logError("ghl.landingNotes", error, { contact: c.id_ghl }); // se reintenta en la próxima corrida
        continue;
      }
    }
    checked++;
    const campaignId = utm.campaignId && known.has(utm.campaignId) ? utm.campaignId : null; // solo campañas de esta cuenta
    if (campaignId) withCampaign++;

    // Anuncio exacto: mismo nombre dentro del conjunto (o de la campaña); solo si hay UNO
    let adId: string | null = null;
    let adsetId: string | null = null;
    if (utm.adName && (utm.adsetId || campaignId)) {
      const name = norm(utm.adName);
      const matches = ads.filter((a) => norm(a.name) === name && (utm.adsetId ? a.adset_id === utm.adsetId : a.campaign_id === campaignId));
      if (matches.length === 1) {
        adId = matches[0].id;
        adsetId = matches[0].adset_id;
      }
    }
    if (adId) exactAd++;

    const patch: Record<string, unknown> = {};
    if (adId) {
      Object.assign(patch, { meta_ad_id: adId, meta_adset_id: adsetId, attribution_inferred: false, ...(campaignId ? { meta_campaign_id: campaignId } : {}) });
    } else if (campaignId && campaignId !== c.meta_campaign_id) {
      // Campaña distinta de la estimada: se corrige y el anuncio se vuelve a estimar dentro de ella
      Object.assign(patch, { meta_campaign_id: campaignId, meta_ad_id: null, meta_adset_id: null, attribution_inferred: false });
    }
    // Se da por resuelto si ya quedó el anuncio exacto, si la nota no trae anuncio, o si hay catálogo y no coincide
    // ninguno. Sin catálogo todavía (falta sincronizar Meta) se vuelve a intentar en la próxima corrida.
    if (adId || !utm.adName || ads.length > 0) patch.landing_note_checked_at = new Date().toISOString();
    if (Object.keys(patch).length === 0) continue;
    const { error: updError } = await db.from("contacts").update(patch).eq("id", c.id);
    if (updError) throw new Error(`update contact landing note: ${updError.message}`);
    if (adId ? adId !== c.meta_ad_id : !!patch.meta_campaign_id) corrected++;
  }
  logInfo("ghl.landingNotes", { checked, corrected, withCampaign, exactAd, adCatalog: ads.length });
  return { checked, corrected, withCampaign, exactAd };
}

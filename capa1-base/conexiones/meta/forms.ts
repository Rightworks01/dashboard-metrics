import { fetchJson } from "@base/conexiones/http";
import { logError, logInfo } from "@base/conexiones/log";
import { graphUrl, metaAccountId, metaRetryable } from "@base/conexiones/meta/client";
import { supabaseAdmin, upsertRows } from "@base/conexiones/supabase/admin";

// Formularios instantáneos de Facebook: qué formulario usa cada anuncio y qué preguntas tiene. Cada pregunta se
// empareja con el custom field de GHL del mismo nombre (así lo mapea GHL), para mostrar en Audiencia solo esos campos.

type Cta = { value?: { lead_gen_form_id?: string } };
type Ad = {
  id: string; name?: string; status?: string; campaign_id?: string; adset_id?: string;
  creative?: {
    video_id?: string; object_type?: string;
    object_story_spec?: { link_data?: { call_to_action?: Cta }; video_data?: { call_to_action?: Cta } };
    asset_feed_spec?: { call_to_actions?: Cta[]; videos?: unknown[] };
  };
};

/** ¿El anuncio es un video? (creativo de video, o con videos entre sus variantes) */
const isVideo = (ad: Ad): boolean =>
  !!ad.creative?.video_id || ad.creative?.object_type === "VIDEO" || !!ad.creative?.object_story_spec?.video_data
  || (ad.creative?.asset_feed_spec?.videos?.length ?? 0) > 0;
type AdsPage = { data: Ad[]; paging?: { next?: string } };
type Question = { key?: string; label?: string; type?: string };

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function formOf(ad: Ad): string | null {
  const c = ad.creative;
  return c?.object_story_spec?.link_data?.call_to_action?.value?.lead_gen_form_id
    ?? c?.object_story_spec?.video_data?.call_to_action?.value?.lead_gen_form_id
    ?? c?.asset_feed_spec?.call_to_actions?.find((a) => a.value?.lead_gen_form_id)?.value?.lead_gen_form_id
    ?? null;
}

async function formDetails(formId: string): Promise<{ name: string; questions: Question[] }> {
  // Las preguntas se leen con el token de la página dueña del formulario
  const base = await fetchJson<{ name?: string; page?: { id?: string } }>(graphUrl(formId, { fields: "name,page" }), {}, "Meta form", metaRetryable);
  let questions: Question[] = [];
  if (base.page?.id) {
    const page = await fetchJson<{ access_token?: string }>(graphUrl(base.page.id, { fields: "access_token" }), {}, "Meta page token", metaRetryable);
    if (page.access_token) {
      const version = process.env.META_API_VERSION ?? "v23.0";
      const url = `https://graph.facebook.com/${version}/${formId}?${new URLSearchParams({ fields: "name,questions", access_token: page.access_token })}`;
      questions = (await fetchJson<{ questions?: Question[] }>(url, {}, "Meta form questions", metaRetryable)).questions ?? [];
    }
  }
  return { name: base.name?.trim() || formId, questions };
}

export async function syncMetaForms(): Promise<{ ads: number; forms: number }> {
  const db = supabaseAdmin();
  const adForms = new Map<string, string>();
  const ads: Ad[] = [];
  let url: string | undefined = graphUrl(`act_${metaAccountId()}/ads`, { fields: "id,name,status,campaign_id,adset_id,creative{video_id,object_type,object_story_spec,asset_feed_spec}", limit: "100" });
  for (let i = 0; url && i < 20; i++) {
    const page: AdsPage = await fetchJson<AdsPage>(url, {}, "Meta ads forms", metaRetryable);
    for (const ad of page.data) {
      ads.push(ad);
      const form = formOf(ad);
      if (form) adForms.set(ad.id, form);
    }
    url = page.paging?.next;
  }
  const syncedAt = new Date().toISOString();
  // Catálogo de anuncios: nombre y si es video (Anuncios y Calidad de datos los muestran por nombre)
  await upsertRows("meta_ads", ads.filter((a) => a.name?.trim()).map((a) => ({
    id: a.id, name: a.name!.trim(), campaign_id: a.campaign_id ?? null, adset_id: a.adset_id ?? null,
    status: a.status ?? null, is_video: isVideo(a), synced_at: syncedAt,
  })), "id");
  await upsertRows("meta_ad_forms", [...adForms.entries()].map(([ad_id, form_id]) => ({ ad_id, form_id, synced_at: syncedAt })), "ad_id");

  const { data: catalog, error } = await db.from("crm_custom_fields").select("id, name, field_key").returns<{ id: string; name: string; field_key: string | null }[]>();
  if (error) throw new Error(`crm_custom_fields: ${error.message}`);
  const byName = new Map<string, string>();
  for (const f of catalog ?? []) {
    byName.set(norm(f.name), f.id);
    if (f.field_key) byName.set(norm(f.field_key.replace(/^contact\./, "")), f.id);
  }

  let forms = 0;
  for (const formId of new Set(adForms.values())) {
    try {
      const { name, questions } = await formDetails(formId);
      const fieldIds = new Set<string>();
      for (const q of questions) {
        const id = (q.label && byName.get(norm(q.label))) || (q.key && byName.get(norm(q.key)));
        if (id) fieldIds.add(id);
      }
      await upsertRows("lead_forms", [{
        id: `fb:${formId}`, source: "facebook", name, field_ids: [...fieldIds],
        questions: questions.map((q) => ({ key: q.key ?? null, label: q.label ?? null, type: q.type ?? null })), synced_at: syncedAt,
      }], "id");
      forms++;
    } catch (e) {
      logError("meta.forms", e, { formId });
    }
  }
  logInfo("meta.forms", { ads: adForms.size, forms });
  return { ads: adForms.size, forms };
}

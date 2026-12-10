import { puede } from "@cuentas/roles";
import { NextResponse } from "next/server";
import { myAccess } from "@cuentas/auth";
import { reconcileGhl } from "@base/conexiones/ghl/reconcile";
import { logError, logInfo } from "@base/conexiones/log";
import { syncMetaCampaigns } from "@base/conexiones/meta/campaigns";
import { syncMetaAds } from "@base/conexiones/meta/sync";
import { refreshMetrics } from "@base/conexiones/supabase/admin";
import { isSameOrigin } from "@base/conexiones/origin";
import { takeSyncSlot } from "@base/conexiones/sync-cooldown";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Botones "Sincronizar GHL / Meta" del menú: lo mismo que los crons, a pedido, con la sesión de Supabase en vez de
// CRON_SECRET. Ventanas de un run normal: 26 h en GHL, 3 días en Meta.
// Todas las cuentas (`sincronizar_basico`); quien no es admin tiene una espera compartida (Meta 2 min, GHL 10 min:
// si alguien del equipo sincronizó hace poco no se vuelve a pedir), Meta solo de ayer+hoy, y un resumen sin cifras
// de la cuenta.
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return NextResponse.json({ error: "origen no permitido" }, { status: 403 });
  const access = await myAccess().catch(() => null);
  if (!puede(access, "sincronizar_basico")) return NextResponse.json({ error: "no autorizado" }, { status: 401 });
  const admin = puede(access, "sincronizar");

  const job = new URL(req.url).searchParams.get("job");
  if (job !== "ghl" && job !== "meta") return NextResponse.json({ error: "job inválido" }, { status: 400 });

  if (!admin) {
    const wait = await takeSyncSlot(job, job === "ghl" ? 10 : 2);
    if (wait > 0) {
      return NextResponse.json({
        ok: true,
        summary: `Ya se actualizó hace poco (lo hizo alguien del equipo). Podrás volver a pulsar en ${wait} min.`,
      });
    }
  }

  try {
    if (job === "ghl") {
      const r = await reconcileGhl(26);
      await refreshMetrics();
      logInfo("sync.manual.ghl", { user: access.email, admin, ...r });
      return NextResponse.json({
        ok: true,
        summary: admin
          ? `${r.contacts} contactos · ${r.opportunities} oportunidades · ${r.messages} mensajes · ${r.appointments} citas`
          : "Listo: leads, mensajes y citas al día.",
      });
    }
    const [ads, campaigns] = await Promise.all([syncMetaAds(admin ? 3 : 2), syncMetaCampaigns()]);
    await refreshMetrics();
    logInfo("sync.manual.meta", { user: access.email, admin, ...ads, ...campaigns });
    return NextResponse.json({
      ok: true,
      summary: admin ? `${campaigns.campaigns} campañas · ${ads.rows} filas de anuncios (${ads.since} → ${ads.until})` : "Listo: gasto de Meta y CPL al día.",
    });
  } catch (error) {
    logError(`sync.manual.${job}`, error, { user: access.email });
    return NextResponse.json({ error: `falló la sincronización de ${job === "ghl" ? "GHL" : "Meta"}` }, { status: 500 });
  }
}

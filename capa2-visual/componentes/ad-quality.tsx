import type { ReactNode } from "react";
import { fmtInt, fmtPct } from "@base/util/format";
import type { AdInfo, RollupRow } from "@base/datos/metrics";

/** Nombre del anuncio con su etiqueta Video / Imagen; si aún no se sincronizó el nombre, su número. */
export function AdLabel({ id, info, campaign }: { id: string; info?: AdInfo; campaign?: string }) {
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-1.5">
        {info
          ? <span className="truncate font-medium text-ink" title={`${info.name} · ${id}`}>{info.name}</span>
          : <span className="font-mono text-xs text-ink" title="Pulsa «Meta» en el menú para traer el nombre">{id}</span>}
        {info && (
          <span className="shrink-0 rounded-full bg-accent-soft px-1.5 py-px text-[11px] font-medium text-accent">{info.isVideo ? "Video" : "Imagen"}</span>
        )}
      </div>
      {campaign && <div className="max-w-72 truncate text-xs text-ink-3" title={campaign}>{campaign}</div>}
    </div>
  );
}

function TopList({ title, rows, value, label, catalog, campaignName, empty }: {
  title: string; rows: RollupRow[]; value: (r: RollupRow) => number; label: (r: RollupRow) => ReactNode;
  catalog: Map<string, AdInfo>; campaignName: Map<string, string>; empty: string;
}) {
  const top = [...rows].filter((r) => value(r) > 0).sort((a, b) => value(b) - value(a) || b.leads_ghl - a.leads_ghl).slice(0, 3);
  return (
    <div>
      <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-ink-3">{title}</h3>
      {top.length === 0 ? <p className="text-sm text-ink-3">{empty}</p> : (
        <ol className="space-y-2">
          {top.map((r, i) => (
            <li key={r.key} className="flex items-center gap-3 rounded-xl border border-line bg-plane px-3 py-2.5">
              <span className={`grid size-7 shrink-0 place-items-center rounded-full text-sm font-bold ${i === 0 ? "bg-warning-soft text-warning-ink" : "bg-surface-2 text-ink-2"}`}>{i + 1}</span>
              <AdLabel id={r.key} info={catalog.get(r.key)} campaign={campaignName.get(r.campaign_id ?? "")} />
              <div className="ml-auto shrink-0 text-right tabular-nums">
                <span className="block text-lg font-semibold leading-tight text-ink">{fmtInt(value(r))}</span>
                <span className="text-xs text-ink-3">{label(r)}</span>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** Top 3 de anuncios por leads que respondieron y por leads con cita (cruce CRM ↔ Meta). */
export function TopAds({ ads, catalog, campaignName }: { ads: RollupRow[]; catalog: Map<string, AdInfo>; campaignName: Map<string, string> }) {
  const of = (n: number, r: RollupRow) => `de ${fmtInt(r.leads_ghl)} leads · ${fmtPct(r.leads_ghl > 0 ? n / r.leads_ghl : null)}`;
  return (
    <div className="grid gap-5 md:grid-cols-2">
      <TopList title="Top 3 · más leads que respondieron" rows={ads} value={(r) => r.leads_responded} label={(r) => of(r.leads_responded, r)}
        catalog={catalog} campaignName={campaignName} empty="Ningún lead ha respondido en este rango." />
      <TopList title="Top 3 · más leads con cita" rows={ads} value={(r) => r.opps_appointment} label={(r) => of(r.opps_appointment, r)}
        catalog={catalog} campaignName={campaignName} empty="Ningún lead tiene cita en este rango." />
    </div>
  );
}

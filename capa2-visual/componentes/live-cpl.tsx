import { fmtInt, fmtMoney } from "@base/util/format";
import { LiveBadge } from "@visual/componentes/live-badge";
import { Card } from "@visual/componentes/ui";

export type LiveCplItem = { id: string; name: string; leads: number; cpl: number | null };

/** Tarjeta «CPL real por campaña» (Leads): una caja por campaña con sus leads en la lista y su costo por lead. */
export function LiveCplCard({ items, rangeLabel, spendSyncedAt, lastLeadAt }: {
  items: LiveCplItem[]; rangeLabel: string; spendSyncedAt: string | null; lastLeadAt: string | null;
}) {
  return (
    <Card title={`CPL real por campaña · ${rangeLabel}`}
      subtitle="CPL real = lo gastado en Meta en la campaña ÷ los leads que llegaron al CRM en estas fechas. Cambia durante el día, a medida que se gasta y entran leads. Es el dato actual, el mismo que usa el equipo.">
      <div className="mb-3"><LiveBadge spendSyncedAt={spendSyncedAt} lastLeadAt={lastLeadAt} /></div>
      {items.length === 0 ? <p className="text-sm text-ink-3">No hay campañas activas en esta pestaña.</p> : (
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((c) => (
            <li key={c.id} className="rounded-xl border border-line bg-surface-2/40 px-3 py-2.5">
              <p className="truncate text-sm font-medium text-ink" title={c.name}>{c.name}</p>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <span className="text-xs text-ink-3">{fmtInt(c.leads)} {c.leads === 1 ? "lead" : "leads"} en esta lista</span>
                <span className="text-lg font-semibold tabular-nums text-ink">{fmtMoney(c.cpl)}<span className="ml-1 text-xs font-normal text-ink-3">por lead</span></span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

// Indicador «En vivo» (Leads y Mi consumo): cuándo llegó el último lead y cuándo se guardó el gasto de Meta.
// Recarga los datos del servidor cada `refreshSec` mientras la pestaña está visible.
const ago = (iso: string | null, now: number) => {
  if (!iso) return "sin datos";
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (min < 1) return "hace menos de 1 min";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  return h < 24 ? `hace ${h} h` : `hace ${Math.round(h / 24)} d`;
};

export function LiveBadge({ spendSyncedAt, lastLeadAt, refreshSec = 60 }: { spendSyncedAt: string | null; lastLeadAt: string | null; refreshSec?: number }) {
  const router = useRouter();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    const refresh = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, refreshSec * 1000);
    return () => { clearInterval(tick); clearInterval(refresh); };
  }, [router, refreshSec]);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3" aria-live="polite">
      <span className="inline-flex items-center gap-1.5 rounded-full bg-good-soft px-2 py-0.5 font-semibold text-good-ink">
        <span className="relative flex size-2">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-good-ink opacity-60 motion-reduce:animate-none" />
          <span className="relative inline-flex size-2 rounded-full bg-good-ink" />
        </span>
        En vivo
      </span>
      <span>Leads: al instante (último {ago(lastLeadAt, now)})</span>
      <span aria-hidden="true">·</span>
      <span>Gasto de Meta: actualizado {ago(spendSyncedAt, now)}</span>
      <span aria-hidden="true">·</span>
      <span>Se actualiza solo cada {refreshSec >= 60 ? `${Math.round(refreshSec / 60)} min` : `${refreshSec} s`}</span>
    </div>
  );
}

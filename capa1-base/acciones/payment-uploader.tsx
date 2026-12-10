"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { supabaseBrowser } from "@base/conexiones/supabase/browser";
import { parseReceipt } from "@base/util/receipt-parse";
import type { PaymentResult, UploadTicket } from "@base/datos/payments";

// Registrar un pago del presupuesto, con comprobante opcional. Si es imagen, el navegador la lee con OCR
// (tesseract.js, español + inglés: la imagen NO sale a terceros; solo se descarga el motor de lectura) y propone
// monto, fecha y referencia, que la persona revisa antes de guardar. PDF: datos a mano.
// Las acciones llegan por props con el permiso ya comprobado (Capa 3).
export type PaymentActions = {
  prepare: (agentId: string, name: string, type: string) => Promise<UploadTicket>;
  save: (agentId: string, form: FormData) => Promise<PaymentResult>;
  remove: (agentId: string, id: string) => Promise<PaymentResult>;
};

const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const input = "w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-ink shadow-sm outline-none focus:border-accent";

/** Tras guardar o borrar: si el presupuesto estaba escrito a mano en la URL, se quita para que se vuelva a sumar. */
function useAfterChange() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return () => {
    if (params.has("presupuesto")) {
      const next = new URLSearchParams(params.toString());
      next.delete("presupuesto");
      router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
    } else router.refresh();
  };
}

export function PaymentUploader({ agentId, actions }: { agentId: string; actions: PaymentActions }) {
  const afterChange = useAfterChange();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [fields, setFields] = useState({ amount: "", paidAt: "", reference: "", notes: "" });
  const [ocrText, setOcrText] = useState("");
  const [ocr, setOcr] = useState<{ state: "idle" | "reading" | "done" | "failed"; pct: number }>({ state: "idle", pct: 0 });
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  const reset = () => {
    setFile(null); setFields({ amount: "", paidAt: "", reference: "", notes: "" }); setOcrText("");
    setOcr({ state: "idle", pct: 0 }); setError(null);
  };

  const pick = async (f: File | null) => {
    setError(null);
    setOcr({ state: "idle", pct: 0 });
    if (!f) { setFile(null); return; }
    if (!TYPES.includes(f.type)) { setError("Solo JPG, PNG, WEBP o PDF."); return; }
    if (f.size > MAX_BYTES) { setError("El archivo pesa más de 10 MB."); return; }
    setFile(f);
    if (!f.type.startsWith("image/")) return; // PDF: datos a mano
    setOcr({ state: "reading", pct: 0 });
    try {
      const { createWorker } = await import("tesseract.js");
      const worker = await createWorker(["spa", "eng"], 1, {
        logger: (m: { status: string; progress: number }) => {
          if (m.status === "recognizing text") setOcr({ state: "reading", pct: Math.round(m.progress * 100) });
        },
      });
      const { data } = await worker.recognize(f);
      await worker.terminate();
      const found = parseReceipt(data.text);
      setOcrText(data.text);
      // Solo rellena lo que está vacío: no pisa lo que la persona ya escribió.
      setFields((prev) => ({
        ...prev,
        amount: prev.amount || found.amount,
        paidAt: prev.paidAt || found.paidAt,
        reference: prev.reference || found.reference,
      }));
      setOcr({ state: "done", pct: 100 });
    } catch {
      setOcr({ state: "failed", pct: 0 });
    }
  };

  const submit = () => {
    setError(null);
    startSaving(async () => {
      let filePath = "";
      if (file) {
        const ticket = await actions.prepare(agentId, file.name, file.type);
        if (!ticket.path || !ticket.token) { setError(ticket.error ?? "No se pudo subir el comprobante."); return; }
        const { error: upErr } = await supabaseBrowser().storage.from("receipts")
          .uploadToSignedUrl(ticket.path, ticket.token, file, { contentType: file.type });
        if (upErr) { setError("No se pudo subir el comprobante. Intenta de nuevo."); return; }
        filePath = ticket.path;
      }
      const form = new FormData();
      form.set("amount", fields.amount); form.set("paidAt", fields.paidAt);
      form.set("reference", fields.reference); form.set("notes", fields.notes);
      form.set("filePath", filePath); form.set("fileName", file?.name ?? ""); form.set("ocrText", ocrText);
      const r = await actions.save(agentId, form);
      if (r.error) { setError(r.error); return; }
      reset();
      setOpen(false);
      afterChange();
    });
  };

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}
        className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 print:hidden">
        + Registrar un pago
      </button>
    );
  }

  const set = (k: keyof typeof fields) => (e: { target: { value: string } }) => setFields((p) => ({ ...p, [k]: e.target.value }));
  return (
    <div className="w-full rounded-xl border border-line bg-surface-2/40 p-4 print:hidden">
      <label className="block text-sm">
        <span className="mb-1 block font-medium text-ink">Comprobante (opcional)</span>
        <input type="file" accept={TYPES.join(",")} onChange={(e) => pick(e.target.files?.[0] ?? null)}
          className="block w-full text-sm text-ink-2 file:mr-3 file:rounded-lg file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-ink" />
        <span className="mt-1 block text-xs text-ink-3">
          JPG, PNG, WEBP o PDF, hasta 10 MB. Si es una captura, leemos el monto, la fecha y la referencia por ti
          (en tu navegador; la imagen no se manda a nadie más).
        </span>
      </label>
      <p role="status" aria-live="polite" className="mt-2 min-h-5 text-xs">
        {ocr.state === "reading" && <span className="text-ink-2">Leyendo el comprobante… {ocr.pct} %</span>}
        {ocr.state === "done" && <span className="text-good-ink">✓ Leído: revisa los datos que encontramos.</span>}
        {ocr.state === "failed" && <span className="text-warning-ink">No se pudo leer la imagen: escribe los datos a mano.</span>}
        {file?.type === "application/pdf" && <span className="text-ink-3">PDF: escribe los datos a mano.</span>}
      </p>
      <div className="mt-2 grid gap-3 sm:grid-cols-3">
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-ink">Monto pagado</span>
          <input value={fields.amount} onChange={set("amount")} inputMode="decimal" placeholder="$0.00" className={`${input} tabular-nums`} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-ink">Fecha del pago</span>
          <input type="date" value={fields.paidAt} onChange={set("paidAt")} className={input} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-ink">Referencia / confirmación</span>
          <input value={fields.reference} onChange={set("reference")} maxLength={120} className={input} />
        </label>
      </div>
      <label className="mt-3 block text-sm">
        <span className="mb-1 block font-medium text-ink">Nota</span>
        <input value={fields.notes} onChange={set("notes")} maxLength={500} className={input} />
      </label>
      {error && <p className="mt-2 text-sm text-critical">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button type="button" onClick={submit} disabled={saving || ocr.state === "reading"}
          className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60">
          {saving ? "Guardando…" : "Guardar pago"}
        </button>
        <button type="button" onClick={() => { reset(); setOpen(false); }} disabled={saving}
          className="rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-ink-2 hover:bg-surface-2">
          Cancelar
        </button>
      </div>
    </div>
  );
}

export function DeletePaymentButton({ agentId, id, remove }: { agentId: string; id: string; remove: PaymentActions["remove"] }) {
  const afterChange = useAfterChange();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-1.5 print:hidden">
      <button type="button" disabled={pending}
        onClick={() => {
          if (!window.confirm("¿Borrar este pago? También se borra su comprobante.")) return;
          start(async () => {
            const r = await remove(agentId, id);
            if (r.error) setError(r.error); else afterChange();
          });
        }}
        className="rounded-md px-2 py-0.5 text-xs font-medium text-critical hover:bg-critical-soft disabled:opacity-60">
        {pending ? "…" : "Borrar"}
      </button>
      {error && <span className="text-xs text-critical">{error}</span>}
    </span>
  );
}

"use client";

/** Botón "Descargar PDF": abre el diálogo de impresión (Guardar como PDF). */
export function PrintButton({ label = "Descargar PDF" }: { label?: string } = {}) {
  return (
    <button type="button" onClick={() => window.print()}
      className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 print:hidden">
      {label}
    </button>
  );
}

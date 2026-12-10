"use client";

import type { ReactNode } from "react";

/** Desplegable dentro de un formulario GET que lo envía solo al cambiar (no hace falta pulsar «Calcular»). */
export function AutoSubmitSelect({ name, defaultValue, className, ariaLabel, children }: {
  name: string; defaultValue: string; className?: string; ariaLabel?: string; children: ReactNode;
}) {
  return (
    <select name={name} defaultValue={defaultValue} aria-label={ariaLabel} className={className}
      onChange={(e) => e.currentTarget.form?.requestSubmit()}>
      {children}
    </select>
  );
}

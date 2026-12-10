import { redirect } from "next/navigation";

// El reporte «Campañas e inversión» se retiró a pedido de la dueña (2026-12-10): mezclaba la inversión de las campañas
// activas con el consumo de los agentes y confundía. Los enlaces guardados van a Presupuesto por agente.
export default function CampanasReportRemoved() {
  redirect("/reportes");
}

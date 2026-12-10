import { redirect } from "next/navigation";

// «Gasto por agente» ahora vive en Reportes (/reportes/agentes), con el CPL real de cada campaña (el mismo cálculo
// que «Mi consumo» y «Presupuesto por agente»). Se conserva esta dirección para los enlaces guardados.
type SearchParams = Promise<{ from?: string; to?: string }>;

export default async function GastosPage({ searchParams }: { searchParams: SearchParams }) {
  const { from, to } = await searchParams;
  const q = new URLSearchParams();
  if (from) q.set("from", from);
  if (to) q.set("to", to);
  redirect(q.size ? `/reportes/agentes?${q}` : "/reportes/agentes");
}

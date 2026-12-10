import { accesoA } from "@cuentas/roles";
import { deletePayment, preparePaymentUpload, savePayment } from "@cuentas/acciones";
import { NoAccessNote } from "@visual/componentes/ui";
import { BudgetScreen, type BudgetParams } from "./budget-screen";

export const dynamic = "force-dynamic";
export const metadata = { title: "Presupuesto por agente · Reportes · Right Works" };

// Reportes → «Presupuesto por agente» (solo admins): la misma pantalla que «Mi consumo», eligiendo el agente.
export default async function ReportesPage({ searchParams }: { searchParams: Promise<BudgetParams> }) {
  if (!(await accesoA("reportes"))) return <NoAccessNote what="Reportes" />;
  return (
    <BudgetScreen params={await searchParams} mode="admin" ownAgentId={null}
      paymentActions={{ prepare: preparePaymentUpload, save: savePayment, remove: deletePayment }} />
  );
}

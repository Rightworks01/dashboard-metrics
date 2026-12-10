import { accesoA } from "@cuentas/roles";
import { deletePayment, preparePaymentUpload, savePayment } from "@cuentas/acciones";
import { NoAccessNote } from "@visual/componentes/ui";
import { BudgetScreen, type BudgetParams } from "../reportes/budget-screen";

export const dynamic = "force-dynamic";
export const metadata = { title: "Mi consumo · Right Works" };

// «Mi consumo»: solo cuentas limitadas a un agente, siempre su propio agente (Capa 3: permiso `consumo`).
export default async function MiConsumoPage({ searchParams }: { searchParams: Promise<BudgetParams> }) {
  const access = await accesoA("consumo");
  if (!access?.agentId) return <NoAccessNote what="Mi consumo" note="Mi consumo es para las cuentas de agente: muestra el presupuesto que consumió cada agente. El administrador lo ve de todos en Reportes." />;
  return (
    <BudgetScreen params={await searchParams} mode="agente" ownAgentId={access.agentId}
      paymentActions={{ prepare: preparePaymentUpload, save: savePayment, remove: deletePayment }} />
  );
}

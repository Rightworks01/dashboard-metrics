"use server";

// Acciones del dashboard que necesitan permiso. Aquí solo se decide QUIÉN puede; lo que hace cada una
// vive en la Capa 1 (capa1-base/). Las páginas las pasan a los botones por props.
import { saveWinValueOp, type WinValueState } from "@base/datos/won-values";
import { setCampaignLineOp, type SetLineResult } from "@base/datos/campaign-lines";
import { parseLinea } from "@base/util/lineas";
import { deletePaymentOp, preparePaymentUploadOp, savePaymentOp, type PaymentResult, type UploadTicket } from "@base/datos/payments";
import { revalidatePath } from "next/cache";
import { myAccess } from "@cuentas/auth";
import { puede } from "@cuentas/roles";

/** Valor real de un ganado en Reportes: solo administradores (los agentes no cargan montos). */
export async function saveWinValue(_: WinValueState, form: FormData): Promise<WinValueState> {
  const access = await myAccess().catch(() => null);
  if (!puede(access, "reportes")) return { error: "Solo un administrador puede cargar valores." };
  return saveWinValueOp(form, access.email);
}

/** Línea de trabajo de una campaña (solo admins). `line` vacío = volver a automática. */
export async function setCampaignLine(campaignId: string, line: string): Promise<SetLineResult> {
  const access = await myAccess().catch(() => null);
  if (!puede(access, "lineas")) return { error: "Solo un administrador puede asignar líneas." };
  const parsed = line ? parseLinea(line) : null;
  if (line && !parsed) return { error: "Línea no válida." };
  const result = await setCampaignLineOp(campaignId, parsed, access.email);
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

// Pagos del presupuesto («Mi consumo» y Reportes → Presupuesto por agente). Un agente carga y borra SOLO los suyos
// (se ignora el agente pedido); el administrador, los de cualquier agente.
async function paymentAgent(requested: string): Promise<{ agentId: string; user: { id: string; email: string } } | null> {
  const access = await myAccess().catch(() => null);
  if (!access) return null;
  if (access.agentId) return { agentId: access.agentId, user: { id: access.userId, email: access.email } };
  if (puede(access, "reportes") && /^[\w-]{1,64}$/.test(requested)) return { agentId: requested, user: { id: access.userId, email: access.email } };
  return null;
}

export async function preparePaymentUpload(agentId: string, name: string, type: string): Promise<UploadTicket> {
  const who = await paymentAgent(agentId);
  if (!who) return { error: "Sin permiso para cargar pagos." };
  return preparePaymentUploadOp(who.agentId, name, type);
}

export async function savePayment(agentId: string, form: FormData): Promise<PaymentResult> {
  const who = await paymentAgent(agentId);
  if (!who) return { error: "Sin permiso para cargar pagos." };
  return savePaymentOp(who.agentId, form, who.user);
}

export async function deletePayment(agentId: string, id: string): Promise<PaymentResult> {
  const who = await paymentAgent(agentId);
  if (!who) return { error: "Sin permiso." };
  return deletePaymentOp(who.agentId, id);
}

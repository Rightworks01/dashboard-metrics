import "server-only";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { logError, logInfo } from "@base/conexiones/log";
import { supabaseAdmin } from "@base/conexiones/supabase/admin";
import { supabaseServer } from "@base/conexiones/supabase/server";

// Pagos del presupuesto de cada agente, con comprobante opcional en el bucket privado `receipts`
// (migración `agent_consumption`). Leer: con la sesión (la RLS deja a un agente solo los suyos). Escribir: service
// role, sin permisos aquí: QUIÉN puede lo decide la Capa 3 (capa3-cuentas/acciones.ts) y pasa el agente ya validado.
export const RECEIPTS_BUCKET = "receipts";
const TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;

export type Payment = {
  id: string; amount: number | null; paidAt: string | null; reference: string | null; notes: string | null;
  fileName: string | null; fileUrl: string | null; hasOcr: boolean; uploadedBy: string | null; createdAt: string;
};
export type PaymentResult = { ok?: boolean; error?: string };
export type UploadTicket = { path?: string; token?: string; error?: string };

/** Pagos de un agente, del más reciente al más antiguo, con URL firmada (1 h) para ver el comprobante. */
export async function listPayments(agentId: string): Promise<Payment[]> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase.from("budget_payments")
    .select("id, amount, paid_at, reference, notes, file_path, file_name, ocr_text, uploaded_by_email, created_at")
    .eq("agent_id", agentId).order("paid_at", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false });
  if (error) throw new Error(`budget_payments: ${error.message}`);
  const rows = data ?? [];
  const paths = rows.map((r) => r.file_path as string | null).filter((p): p is string => !!p);
  const urls = new Map<string, string>();
  if (paths.length) {
    const { data: signed } = await supabaseAdmin().storage.from(RECEIPTS_BUCKET).createSignedUrls(paths, 3600);
    for (const s of signed ?? []) if (s.path && s.signedUrl) urls.set(s.path, s.signedUrl);
  }
  return rows.map((r) => ({
    id: r.id as string, amount: r.amount === null ? null : Number(r.amount), paidAt: (r.paid_at as string | null) ?? null,
    reference: (r.reference as string | null) ?? null, notes: (r.notes as string | null) ?? null,
    fileName: (r.file_name as string | null) ?? null, fileUrl: r.file_path ? urls.get(r.file_path as string) ?? null : null,
    hasOcr: !!r.ocr_text, uploadedBy: (r.uploaded_by_email as string | null) ?? null, createdAt: r.created_at as string,
  }));
}

const uploadSchema = z.object({ name: z.string().min(1).max(200), type: z.enum(TYPES) });

/** URL firmada para que el navegador suba el comprobante directo a Storage, en la carpeta del agente. */
export async function preparePaymentUploadOp(agentId: string, name: string, type: string): Promise<UploadTicket> {
  const parsed = uploadSchema.safeParse({ name, type });
  if (!parsed.success) return { error: "Solo JPG, PNG, WEBP o PDF." };
  const safe = parsed.data.name.normalize("NFD").replace(/[^\w.-]+/g, "_").slice(-80);
  const path = `${agentId}/${randomUUID()}/${safe}`;
  const { data, error } = await supabaseAdmin().storage.from(RECEIPTS_BUCKET).createSignedUploadUrl(path);
  if (error || !data) {
    logError("payments.prepare", error, { agentId });
    return { error: "No se pudo preparar la subida del comprobante." };
  }
  return { path: data.path, token: data.token };
}

const saveSchema = z.object({
  amount: z.string().trim().transform((v) => v.replace(/[$,\s]/g, ""))
    .refine((v) => v === "" || (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 10_000_000), "Monto no válido."),
  paidAt: z.string().trim().refine((v) => v === "" || /^\d{4}-\d{2}-\d{2}$/.test(v), "Fecha no válida."),
  reference: z.string().trim().max(120, "La referencia es muy larga."),
  notes: z.string().trim().max(500, "La nota es muy larga."),
  filePath: z.string().trim().max(400),
  fileName: z.string().trim().max(200),
  ocrText: z.string().max(20_000),
});

export async function savePaymentOp(agentId: string, form: FormData, user: { id: string; email: string }): Promise<PaymentResult> {
  const get = (k: string) => String(form.get(k) ?? "");
  const parsed = saveSchema.safeParse({
    amount: get("amount"), paidAt: get("paidAt"), reference: get("reference"), notes: get("notes"),
    filePath: get("filePath"), fileName: get("fileName"), ocrText: get("ocrText"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos no válidos." };
  const p = parsed.data;
  if (p.amount === "" && p.filePath === "") return { error: "Escribe el monto o sube el comprobante." };
  // El archivo solo puede ser de la carpeta de ESTE agente (no se acepta una ruta de otro).
  if (p.filePath && !p.filePath.startsWith(`${agentId}/`)) return { error: "Comprobante no válido." };
  try {
    const { error } = await supabaseAdmin().from("budget_payments").insert({
      agent_id: agentId, amount: p.amount === "" ? null : Number(p.amount), paid_at: p.paidAt || null,
      reference: p.reference || null, notes: p.notes || null, file_path: p.filePath || null, file_name: p.fileName || null,
      ocr_text: p.ocrText || null, uploaded_by: user.id, uploaded_by_email: user.email,
    });
    if (error) throw error;
    logInfo("payments.save", { agentId, user: user.email, withFile: !!p.filePath });
    revalidatePath("/mi-consumo");
    revalidatePath("/reportes", "layout");
    return { ok: true };
  } catch (error) {
    logError("payments.save", error, { agentId });
    return { error: "No se pudo guardar el pago. Revisa los logs de Vercel (payments.save)." };
  }
}

export async function deletePaymentOp(agentId: string, id: string): Promise<PaymentResult> {
  if (!z.uuid().safeParse(id).success) return { error: "Pago no válido." };
  try {
    const db = supabaseAdmin();
    const { data, error } = await db.from("budget_payments").delete().eq("id", id).eq("agent_id", agentId).select("file_path");
    if (error) throw error;
    if (!data?.length) return { error: "Ese pago no existe o no es de este agente." };
    const path = data[0].file_path as string | null;
    if (path) await db.storage.from(RECEIPTS_BUCKET).remove([path]);
    logInfo("payments.delete", { agentId, id });
    revalidatePath("/mi-consumo");
    revalidatePath("/reportes", "layout");
    return { ok: true };
  } catch (error) {
    logError("payments.delete", error, { agentId, id });
    return { error: "No se pudo borrar el pago." };
  }
}

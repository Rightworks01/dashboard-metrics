import "server-only";
import { supabaseServer } from "@base/conexiones/supabase/server";

// Usuarios de GHL (crm_users: id → nombre). Para mostrar a cada agente por su nombre, nunca por su ID.
export type CrmUser = { id: string; name: string };

export async function getCrmUsers(): Promise<CrmUser[]> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase.from("crm_users").select("id, name").order("name");
  if (error) throw new Error(`crm_users: ${error.message}`);
  return (data ?? []) as CrmUser[];
}

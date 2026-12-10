// Un agente se muestra SIEMPRE por su nombre (crm_users), nunca por su ID de GHL: regla de la dueña para toda
// pantalla, PDF o CSV. Si el usuario aún no se sincronizó, un texto neutro en vez del ID.
export const SIN_NOMBRE = "Usuario de GHL (sin nombre aún)";

export function agentLabel(name: string | null | undefined, id: string | null | undefined, sinAgente = "Sin agente"): string {
  if (!id) return sinAgente;
  return name?.trim() || SIN_NOMBRE;
}

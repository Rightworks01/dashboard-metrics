// Demografía de los reportes: de dónde son los leads que mejor responden. Funciones puras.
// Puntaje de un estado = suma de lo que logró cada uno de sus leads:
//   respondió → PUNTOS_RESPUESTA · tuvo cita → PUNTOS_CITA (además de los de la respuesta, si respondió).
export const PUNTOS_RESPUESTA = 1;
export const PUNTOS_CITA = 3;

type StateIn = { code: string; name: string; leads: number; responded: number; appointments: number; won: number };
export type StateScore = StateIn & { score: number; responseRate: number | null; appointmentRate: number | null };

/** Estados con su puntaje, de mayor a menor (empate: más citas, luego más leads). */
export function scoreStates(states: StateIn[]): StateScore[] {
  return states
    .map((s) => ({
      ...s,
      score: s.responded * PUNTOS_RESPUESTA + s.appointments * PUNTOS_CITA,
      responseRate: s.leads > 0 ? s.responded / s.leads : null,
      appointmentRate: s.leads > 0 ? s.appointments / s.leads : null,
    }))
    .sort((a, b) => b.score - a.score || b.appointments - a.appointments || b.leads - a.leads);
}

/** El estado con más de algo (null si nadie tiene). */
export function topState(states: StateScore[], by: "leads" | "responded" | "appointments"): StateScore | null {
  const best = [...states].sort((a, b) => b[by] - a[by] || b.leads - a.leads)[0];
  return best && best[by] > 0 ? best : null;
}
